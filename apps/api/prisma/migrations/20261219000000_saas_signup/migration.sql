-- Self sign-up, Sign in with Google / Microsoft / Zoho, email verification and plans.

















-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "country" TEXT NOT NULL DEFAULT 'IN',
ADD COLUMN     "industry" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "plan" TEXT NOT NULL DEFAULT 'TRIAL',
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "teamSize" TEXT,
ADD COLUMN     "trialEndsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "UserIdentity" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserIdentity_provider_subject_idx" ON "UserIdentity"("provider", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "UserIdentity_tenantId_provider_subject_key" ON "UserIdentity"("tenantId", "provider", "subject");

-- CreateIndex

-- AddForeignKey
ALTER TABLE "UserIdentity" ADD CONSTRAINT "UserIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─────────────────────────── Rules ───────────────────────────

ALTER TABLE "UserIdentity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserIdentity" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "UserIdentity" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "UserIdentity" FOR EACH ROW EXECUTE FUNCTION audit_row('USER', 'userId');

-- Sign-in by email alone (no workspace typed) and by a linked Google / Microsoft / Zoho account must find
-- users across organisations, which row-level security hides. These two functions reveal only ids, and the
-- API answers with workspace names only after the password or the provider has proved the person.

CREATE OR REPLACE FUNCTION auth_users_by_email(p_email text)
RETURNS TABLE ("tenantId" uuid, "userId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u."tenantId", u.id FROM "User" u
  JOIN "Tenant" t ON t.id = u."tenantId"
  WHERE u.email = lower(trim(p_email)) AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
  ORDER BY u."createdAt"
  LIMIT 20;
$$;

CREATE OR REPLACE FUNCTION auth_users_by_identity(p_provider text, p_subject text)
RETURNS TABLE ("tenantId" uuid, "userId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i."tenantId", i."userId" FROM "UserIdentity" i
  JOIN "User" u ON u.id = i."userId"
  JOIN "Tenant" t ON t.id = i."tenantId"
  WHERE i.provider = p_provider AND i.subject = p_subject AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION auth_users_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_users_by_identity(text, text) FROM PUBLIC;

-- Users created by admins before this release count as verified.
UPDATE "User" SET "emailVerifiedAt" = "createdAt" WHERE "emailVerifiedAt" IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "UserIdentity" TO crm_app;
    GRANT EXECUTE ON FUNCTION auth_users_by_email(text), auth_users_by_identity(text, text) TO crm_app;
  END IF;
END $$;
