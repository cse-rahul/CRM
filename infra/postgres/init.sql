-- crm_shadow is a scratch database for `prisma migrate diff --from-migrations`.
-- Runs once when the Postgres volume is first created (docker-entrypoint-initdb.d).
-- crm (superuser, table owner) runs migrations; crm_app is what the API connects as.
-- crm_app is not a superuser and has no BYPASSRLS, so row-level security applies to it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    CREATE ROLE crm_app LOGIN PASSWORD 'crm_app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
SELECT 'CREATE DATABASE crm_test OWNER crm' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'crm_test')\gexec
SELECT 'CREATE DATABASE crm_shadow OWNER crm' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'crm_shadow')\gexec
