-- Print templates for quotes, sales orders and proforma invoices.
CREATE TABLE "PrintTemplate" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PrintTemplate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PrintTemplate_tenantId_module_name_key" ON "PrintTemplate"("tenantId", "module", "name");
CREATE INDEX "PrintTemplate_tenantId_module_idx" ON "PrintTemplate"("tenantId", "module");
-- At most one default per module.
CREATE UNIQUE INDEX "PrintTemplate_one_default" ON "PrintTemplate"("tenantId", "module") WHERE "isDefault";
ALTER TABLE "PrintTemplate" ADD CONSTRAINT "PrintTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PrintTemplate" ADD CONSTRAINT "PrintTemplate_module_check" CHECK ("module" IN ('QUOTE', 'SALES_ORDER', 'INVOICE'));

-- Each organisation sees only its own templates.
ALTER TABLE "PrintTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PrintTemplate" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PrintTemplate"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "PrintTemplate" TO crm_app;
  END IF;
END $$;
