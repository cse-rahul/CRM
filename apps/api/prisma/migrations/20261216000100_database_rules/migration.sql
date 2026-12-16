-- Database rules that Prisma cannot express. Runs as the owner role (crm).
--
-- 1. Row-level security on every table with a tenantId column (second wall behind the app's tenant filter).
-- 2. Audit trigger: every create, update and delete on audited tables writes one AuditEvent row in the same
--    transaction, with old/new values and secret fields masked. Modules never write audit rows themselves.
-- 3. AuditEvent is append-only and partitioned by month. DocumentNumber is append-only.
-- 4. Search indexes (pg_trgm, GIN on JSONB custom fields).
-- 5. Grants for the app role crm_app.

-- ─────────────────────────── Session context ───────────────────────────
-- The API sets these with set_config(..., true) at the start of every transaction (see core/database).

CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_setting(name text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.' || name, true), '')
$$;

-- ─────────────────────────── Row-level security ───────────────────────────
-- FORCE makes the policy apply to the table owner too. Superusers still bypass it, which is why the API
-- connects as crm_app. With no app.tenant_id set, app_tenant_id() is NULL and no rows are visible.

DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenantId'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())',
      t.table_name);
  END LOOP;
END $$;

-- ─────────────────────────── Audit partitions ───────────────────────────

CREATE OR REPLACE FUNCTION ensure_audit_partitions(months_back int, months_ahead int) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  m date;
  name text;
BEGIN
  FOR i IN -months_back..months_ahead LOOP
    m := (date_trunc('month', now()) + make_interval(months => i))::date;
    name := format('AuditEvent_%s', to_char(m, 'YYYYMM'));
    IF to_regclass(format('%I', name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE %I PARTITION OF "AuditEvent" FOR VALUES FROM (%L) TO (%L)',
        name, m, (m + interval '1 month')::date);
    END IF;
  END LOOP;
END $$;

-- Catches rows outside the prepared months so an insert never fails; a monthly job keeps partitions ahead.
CREATE TABLE "AuditEvent_default" PARTITION OF "AuditEvent" DEFAULT;
SELECT ensure_audit_partitions(1, 12);

-- ─────────────────────────── Append-only guards ───────────────────────────

CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_event_append_only
  BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER document_number_append_only
  BEFORE UPDATE OR DELETE ON "DocumentNumber"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ─────────────────────────── Audit trigger ───────────────────────────
-- TG_ARGV[0]: module name written to AuditEvent.module. TG_ARGV[1]: id column (default 'id').
-- A soft delete (deletedAt set) is recorded as DELETE, clearing it as RESTORE.

CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  masked  constant text[] := ARRAY['passwordHash', 'totpSecretEnc', 'keyHash', 'refreshTokenHash', 'previousHash'];
  ignored constant text[] := ARRAY['updatedAt', 'version', 'lastLoginAt', 'lastUsedAt', 'failedLoginCount', 'nextSeq'];
  id_col  text := coalesce(TG_ARGV[1], 'id');
  old_j   jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_j   jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  row_j   jsonb := coalesce(new_j, old_j);
  diff    jsonb;
  act     text := CASE TG_OP WHEN 'INSERT' THEN 'CREATE' ELSE TG_OP END;
BEGIN
  SELECT jsonb_object_agg(
           k,
           CASE WHEN k = ANY (masked)
             THEN jsonb_build_object('old', CASE WHEN old_j ? k AND old_j->k <> 'null' THEN '"***"'::jsonb END,
                                     'new', CASE WHEN new_j ? k AND new_j->k <> 'null' THEN '"***"'::jsonb END)
             ELSE jsonb_build_object('old', old_j->k, 'new', new_j->k)
           END)
    INTO diff
  FROM jsonb_object_keys(row_j) AS k
  WHERE k <> ALL (ignored)
    AND k NOT IN ('tenantId', 'createdAt')
    AND (old_j->k) IS DISTINCT FROM (new_j->k)
    AND NOT (TG_OP = 'INSERT' AND new_j->k = 'null');

  IF diff IS NULL THEN
    RETURN NULL; -- only ignored columns changed
  END IF;

  IF TG_OP = 'UPDATE' AND diff ? 'deletedAt' THEN
    act := CASE WHEN new_j->'deletedAt' = 'null' THEN 'RESTORE' ELSE 'DELETE' END;
  END IF;

  INSERT INTO "AuditEvent" ("tenantId", module, "recordId", action, "actorType", "actorId", "requestId", ip, changes)
  VALUES (
    (row_j->>'tenantId')::uuid,
    TG_ARGV[0],
    (row_j->>id_col)::uuid,
    act,
    coalesce(app_setting('actor_type'), 'SYSTEM')::"ActorType",
    app_setting('user_id')::uuid,
    app_setting('request_id'),
    app_setting('ip'),
    diff);
  RETURN NULL;
END $$;

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('User', 'USER', 'id'),
      ('Role', 'ROLE', 'id'),
      ('Profile', 'PROFILE', 'id'),
      ('ProfileModulePermission', 'PROFILE', 'profileId'),
      ('ProfileFieldPermission', 'PROFILE', 'profileId'),
      ('Team', 'TEAM', 'id'),
      ('Territory', 'TERRITORY', 'id'),
      ('SharingRule', 'SHARING_RULE', 'id'),
      ('RecordShare', 'RECORD_SHARE', 'recordId'),
      ('ApiKey', 'API_KEY', 'id'),
      ('IpAllowlistEntry', 'IP_ALLOWLIST', 'id'),
      ('OrgSettings', 'SETTINGS', 'tenantId'),
      ('CustomFieldDefinition', 'CUSTOM_FIELD', 'id'),
      ('IssuingEntity', 'ISSUING_ENTITY', 'id'),
      ('UserIssuingEntity', 'USER', 'userId'),
      ('DocumentSeries', 'DOCUMENT_SERIES', 'id'),
      ('Account', 'ACCOUNT', 'id')
    ) AS v(tbl, module, id_col)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%L, %L)',
      t.tbl, t.module, t.id_col);
  END LOOP;
END $$;

-- ─────────────────────────── Search indexes ───────────────────────────

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "Account_name_trgm_idx" ON "Account" USING gin (name gin_trgm_ops);
CREATE INDEX "Account_customFields_gin_idx" ON "Account" USING gin ("customFields" jsonb_path_ops);
CREATE INDEX "User_name_trgm_idx" ON "User" USING gin (name gin_trgm_ops);

-- ─────────────────────────── Grants ───────────────────────────
-- crm_app is created outside migrations (infra/postgres/init.sql locally, Terraform in AWS).

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT USAGE ON SCHEMA public TO crm_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO crm_app;
    REVOKE UPDATE, DELETE ON "AuditEvent", "DocumentNumber" FROM crm_app;
    REVOKE ALL ON "_prisma_migrations" FROM crm_app;
    GRANT EXECUTE ON FUNCTION app_tenant_id(), app_setting(text) TO crm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
  END IF;
END $$;
