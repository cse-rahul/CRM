-- Record IDs (LD-000123) for every record of every module, and CSV imports that survive restarts.

-- ─────────────────────────── Record IDs ───────────────────────────

CREATE TABLE "RecordSequence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "padding" INTEGER NOT NULL DEFAULT 6,
    "nextSeq" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
    CONSTRAINT "RecordSequence_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RecordSequence_tenantId_module_key" ON "RecordSequence"("tenantId", "module");
ALTER TABLE "RecordSequence" ADD CONSTRAINT "RecordSequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A prefix ends in a non-digit, so the digits after it always read as one number and two IDs never collide.
ALTER TABLE "RecordSequence" ADD CONSTRAINT "RecordSequence_prefix_format" CHECK ("prefix" ~ '^[A-Z][A-Z0-9_/-]{0,9}$' AND "prefix" !~ '[0-9]$');
ALTER TABLE "RecordSequence" ADD CONSTRAINT "RecordSequence_padding_range" CHECK ("padding" BETWEEN 3 AND 10);
ALTER TABLE "RecordSequence" ADD CONSTRAINT "RecordSequence_nextSeq_positive" CHECK ("nextSeq" >= 1);
ALTER TABLE "RecordSequence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RecordSequence" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "RecordSequence"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

-- Numbers a new row and keeps the number on every update. TG_ARGV = module, default prefix.
-- The counter row is locked until the inserting transaction ends: concurrent inserts queue, a rolled-back
-- insert gives its number back, and no code path (form, conversion, import, seed, raw SQL) can skip it.
CREATE OR REPLACE FUNCTION record_no() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_prefix  text;
  v_padding int;
  v_seq     int;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW."recordNo" := OLD."recordNo";
    RETURN NEW;
  END IF;
  UPDATE "RecordSequence" SET "nextSeq" = "nextSeq" + 1, "updatedAt" = now()
   WHERE "tenantId" = NEW."tenantId" AND module = TG_ARGV[0]
   RETURNING prefix, padding, "nextSeq" - 1 INTO v_prefix, v_padding, v_seq;
  IF NOT FOUND THEN
    INSERT INTO "RecordSequence" ("tenantId", module, prefix)
    VALUES (NEW."tenantId", TG_ARGV[0], TG_ARGV[1])
    ON CONFLICT ("tenantId", module) DO NOTHING;
    UPDATE "RecordSequence" SET "nextSeq" = "nextSeq" + 1, "updatedAt" = now()
     WHERE "tenantId" = NEW."tenantId" AND module = TG_ARGV[0]
     RETURNING prefix, padding, "nextSeq" - 1 INTO v_prefix, v_padding, v_seq;
  END IF;
  -- lpad would cut a number longer than the padding, so only pad shorter ones.
  NEW."recordNo" := v_prefix || CASE WHEN length(v_seq::text) >= v_padding THEN v_seq::text ELSE lpad(v_seq::text, v_padding, '0') END;
  RETURN NEW;
END $$;

-- Search: every module's index entry also carries its Record ID, so global search finds "LD-000123".
CREATE OR REPLACE FUNCTION search_index_generic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r      jsonb;
  title  text;
  fields jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "SearchDocument" WHERE module = TG_ARGV[0] AND "recordId" = OLD.id;
    RETURN NULL;
  END IF;
  r := to_jsonb(NEW);
  IF r->>'deletedAt' IS NOT NULL THEN
    DELETE FROM "SearchDocument" WHERE module = TG_ARGV[0] AND "recordId" = NEW.id;
    RETURN NULL;
  END IF;
  SELECT string_agg(r->>c, ' · ' ORDER BY n) INTO title
  FROM unnest(string_to_array(TG_ARGV[1], ',')) WITH ORDINALITY AS u(c, n)
  WHERE coalesce(r->>c, '') <> '';
  SELECT coalesce(jsonb_object_agg(c, r->>c), '{}'::jsonb) INTO fields
  FROM unnest(string_to_array(TG_ARGV[2] || ',recordNo', ',')) AS c
  WHERE coalesce(r->>c, '') <> '';
  PERFORM search_upsert((r->>'tenantId')::uuid, TG_ARGV[0], NEW.id, coalesce(title, ''),
                        fields || search_custom_fields(r->'customFields'),
                        (r->>'ownerId')::uuid, (r->>'territoryId')::uuid);
  RETURN NULL;
END $$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('Lead', 'LEAD', 'LD-'),
      ('Contact', 'CONTACT', 'CT-'),
      ('Account', 'ACCOUNT', 'AC-'),
      ('Deal', 'DEAL', 'DL-'),
      ('Product', 'PRODUCT', 'PD-'),
      ('Quote', 'QUOTE', 'QT-'),
      ('SalesOrder', 'SALES_ORDER', 'SO-'),
      ('Invoice', 'INVOICE', 'IN-'),
      ('Vendor', 'VENDOR', 'VN-'),
      ('PurchaseOrder', 'PURCHASE_ORDER', 'PO-'),
      ('Asset', 'ASSET', 'SN-')
    ) AS v(tbl, module, prefix)
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "recordNo" TEXT', t.tbl);
    -- Number existing records in the order they were made. Numbering is not a change anyone made, so the
    -- audit trigger sits this one out; the search trigger stays on and indexes the new IDs.
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = format('%I', t.tbl)::regclass AND tgname = 'audit') THEN
      EXECUTE format('ALTER TABLE %I DISABLE TRIGGER audit', t.tbl);
    END IF;
    EXECUTE format(
      'UPDATE %I x SET "recordNo" = %L || lpad(n.rn::text, 6, ''0'')
         FROM (SELECT id, row_number() OVER (PARTITION BY "tenantId" ORDER BY "createdAt", id) AS rn FROM %I) n
        WHERE n.id = x.id', t.tbl, t.prefix, t.tbl);
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = format('%I', t.tbl)::regclass AND tgname = 'audit') THEN
      EXECUTE format('ALTER TABLE %I ENABLE TRIGGER audit', t.tbl);
    END IF;
    EXECUTE format(
      'INSERT INTO "RecordSequence" ("tenantId", module, prefix, "nextSeq")
       SELECT "tenantId", %L, %L, count(*) + 1 FROM %I GROUP BY "tenantId"', t.module, t.prefix, t.tbl);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "recordNo" SET NOT NULL', t.tbl);
    EXECUTE format('CREATE UNIQUE INDEX %I ON %I ("tenantId", "recordNo")', t.tbl || '_tenantId_recordNo_key', t.tbl);
    EXECUTE format('CREATE TRIGGER record_no BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION record_no(%L, %L)',
                   t.tbl, t.module, t.prefix);
  END LOOP;
END $$;

-- Accounts have their own search trigger: add the Record ID to its fields and re-index.
CREATE OR REPLACE FUNCTION search_account_fields(a "Account") RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'gstin', a.gstin, 'pan', a.pan, 'phone', a.phone, 'website', a.website, 'industry', a.industry, 'recordNo', a."recordNo"))
         || search_custom_fields(a."customFields")
$$;
SELECT search_upsert(a."tenantId", 'ACCOUNT', a.id, a.name, search_account_fields(a), a."ownerId", a."territoryId")
FROM "Account" a WHERE a."deletedAt" IS NULL;

-- ─────────────────────────── Imports ───────────────────────────

CREATE TABLE "ImportJob" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'MAPPING',
    "mode" TEXT NOT NULL DEFAULT 'CREATE',
    "matchField" TEXT,
    "headers" JSONB NOT NULL,
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "options" JSONB NOT NULL DEFAULT '{}',
    "totalRows" INTEGER NOT NULL,
    "processedRows" INTEGER NOT NULL DEFAULT 0,
    "createdCount" INTEGER NOT NULL DEFAULT 0,
    "updatedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "heartbeatAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ImportJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ImportJob_tenantId_module_createdAt_idx" ON "ImportJob"("tenantId", "module", "createdAt");
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_status_check"
  CHECK ("status" IN ('MAPPING', 'VALIDATED', 'RUNNING', 'INTERRUPTED', 'DONE', 'CANCELLED', 'FAILED', 'UNDONE'));
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_mode_check" CHECK ("mode" IN ('CREATE', 'UPDATE', 'UPSERT'));

CREATE TABLE "ImportRow" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "cells" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "recordId" UUID,
    "message" TEXT,
    CONSTRAINT "ImportRow_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ImportRow_jobId_rowNumber_key" ON "ImportRow"("jobId", "rowNumber");
CREATE INDEX "ImportRow_jobId_status_idx" ON "ImportRow"("jobId", "status");
ALTER TABLE "ImportRow" ADD CONSTRAINT "ImportRow_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ImportRow" ADD CONSTRAINT "ImportRow_status_check"
  CHECK ("status" IN ('PENDING', 'CREATED', 'UPDATED', 'SKIPPED', 'FAILED'));

ALTER TABLE "ImportJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ImportJob" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ImportJob"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
ALTER TABLE "ImportRow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ImportRow" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ImportRow"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "RecordSequence", "ImportJob", "ImportRow" TO crm_app;
    -- Counters only move through the trigger and the settings page; nobody deletes them.
    REVOKE DELETE ON "RecordSequence" FROM crm_app;
  END IF;
END $$;
