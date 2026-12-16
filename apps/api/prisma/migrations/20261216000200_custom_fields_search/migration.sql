-- Global search index. One SearchDocument per searchable record, kept current by per-module triggers,
-- so no module can forget to index. fields keeps each field's text by name, so a search can leave out
-- fields the caller's profile hides; tsv indexes title (weight A) and every field (weight B).

CREATE TABLE "SearchDocument" (
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "recordId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '{}',
    "tsv" tsvector,
    "ownerId" UUID,
    "territoryId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SearchDocument_pkey" PRIMARY KEY ("module","recordId")
);
CREATE INDEX "SearchDocument_tenantId_module_idx" ON "SearchDocument"("tenantId", "module");
CREATE INDEX "SearchDocument_ownerId_idx" ON "SearchDocument"("ownerId");
ALTER TABLE "SearchDocument" ADD CONSTRAINT "SearchDocument_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "SearchDocument_tsv_idx" ON "SearchDocument" USING gin (tsv);
CREATE INDEX "SearchDocument_title_trgm_idx" ON "SearchDocument" USING gin (title gin_trgm_ops);

ALTER TABLE "SearchDocument" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SearchDocument" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SearchDocument"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

-- All values of a flat jsonb object as one string.
CREATE OR REPLACE FUNCTION search_text(j jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(string_agg(value, ' '), '') FROM jsonb_each_text(coalesce(j, '{}'::jsonb))
$$;

-- Custom field values as {'customFields.key': 'text'}; arrays (multi-picklists) are joined with spaces.
CREATE OR REPLACE FUNCTION search_custom_fields(cf jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(
           'customFields.' || key,
           CASE jsonb_typeof(value)
             WHEN 'array' THEN (SELECT string_agg(x, ' ') FROM jsonb_array_elements_text(value) AS x)
             ELSE value #>> '{}'
           END), '{}'::jsonb)
  FROM jsonb_each(coalesce(cf, '{}'::jsonb))
  WHERE jsonb_typeof(value) <> 'null'
$$;

CREATE OR REPLACE FUNCTION search_upsert(
  p_tenant uuid, p_module text, p_record uuid, p_title text, p_fields jsonb, p_owner uuid, p_territory uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO "SearchDocument" ("tenantId", module, "recordId", title, fields, tsv, "ownerId", "territoryId", "updatedAt")
  VALUES (
    p_tenant, p_module, p_record, p_title, p_fields,
    setweight(to_tsvector('simple', coalesce(p_title, '')), 'A') || setweight(to_tsvector('simple', search_text(p_fields)), 'B'),
    p_owner, p_territory, now())
  ON CONFLICT (module, "recordId") DO UPDATE SET
    title = EXCLUDED.title, fields = EXCLUDED.fields, tsv = EXCLUDED.tsv,
    "ownerId" = EXCLUDED."ownerId", "territoryId" = EXCLUDED."territoryId", "updatedAt" = now()
$$;

-- ─────────────── Account ───────────────

CREATE OR REPLACE FUNCTION search_account_fields(a "Account") RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'gstin', a.gstin, 'pan', a.pan, 'phone', a.phone, 'website', a.website, 'industry', a.industry))
         || search_custom_fields(a."customFields")
$$;

CREATE OR REPLACE FUNCTION search_index_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW."deletedAt" IS NOT NULL THEN
    DELETE FROM "SearchDocument" WHERE module = 'ACCOUNT' AND "recordId" = coalesce(NEW.id, OLD.id);
  ELSE
    PERFORM search_upsert(NEW."tenantId", 'ACCOUNT', NEW.id, NEW.name, search_account_fields(NEW), NEW."ownerId", NEW."territoryId");
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER search_index
  AFTER INSERT OR DELETE OR UPDATE OF name, gstin, pan, phone, website, industry, "customFields", "ownerId", "territoryId", "deletedAt"
  ON "Account"
  FOR EACH ROW EXECUTE FUNCTION search_index_account();

-- Backfill (runs as the owner, so RLS does not hide rows here).
SELECT search_upsert(a."tenantId", 'ACCOUNT', a.id, a.name, search_account_fields(a), a."ownerId", a."territoryId")
FROM "Account" a WHERE a."deletedAt" IS NULL;

-- ─────────────── Custom field definitions are audited ───────────────
-- (CustomFieldDefinition already has the audit trigger from database_rules.)

-- ─────────────── Grants ───────────────
-- The app reads the index; only the triggers write it.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT ON "SearchDocument" TO crm_app;
    REVOKE INSERT, UPDATE, DELETE ON "SearchDocument" FROM crm_app;
    GRANT EXECUTE ON FUNCTION search_text(jsonb) TO crm_app;
  END IF;
END $$;
