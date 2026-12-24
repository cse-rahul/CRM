-- Buttons an organisation turns off per module: for everyone or for some profiles.
CREATE TABLE "ButtonRule" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "button" TEXT NOT NULL,
    "everyone" BOOLEAN NOT NULL DEFAULT false,
    "profileIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ButtonRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ButtonRule_tenantId_module_button_key" ON "ButtonRule"("tenantId", "module", "button");
ALTER TABLE "ButtonRule" ADD CONSTRAINT "ButtonRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each organisation sees only its own rules.
ALTER TABLE "ButtonRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ButtonRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ButtonRule"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ButtonRule" TO crm_app;
  END IF;
END $$;
