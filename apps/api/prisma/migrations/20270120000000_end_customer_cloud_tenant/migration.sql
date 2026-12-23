-- End customer and Microsoft tenant.
-- A deal, quote, order or invoice is billed to its account (a partner, a parent or a sister company) and may be for
-- another account, the end customer. Microsoft licences are sold on the end customer's tenant (its directory id and
-- domain), kept on that account and picked on the deal; the subscription carries Microsoft's subscription id.

CREATE TABLE "CloudTenant" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'Microsoft',
    "name" TEXT,
    "directoryId" UUID,
    "primaryDomain" TEXT NOT NULL,
    "customDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CloudTenant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CloudTenant_provider_check" CHECK ("provider" IN ('Microsoft', 'Google', 'Other')),
    CONSTRAINT "CloudTenant_domain_check" CHECK ("primaryDomain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$')
);
ALTER TABLE "CloudTenant" ADD CONSTRAINT "CloudTenant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "CloudTenant_tenantId_accountId_idx" ON "CloudTenant"("tenantId", "accountId");
-- One record per Microsoft tenant in the organisation: by its directory id and by its primary domain.
CREATE UNIQUE INDEX "CloudTenant_tenantId_directoryId_key" ON "CloudTenant"("tenantId", "directoryId");
CREATE UNIQUE INDEX "CloudTenant_tenantId_primaryDomain_key" ON "CloudTenant"("tenantId", "primaryDomain");

ALTER TABLE "CloudTenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CloudTenant" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CloudTenant" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "CloudTenant" FOR EACH ROW EXECUTE FUNCTION audit_row('ACCOUNT', 'accountId');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Deal', 'Quote', 'SalesOrder', 'Invoice']
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "endCustomerId" UUID', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN "cloudTenantId" UUID', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("endCustomerId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE', t, t || '_endCustomerId_fkey');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("cloudTenantId") REFERENCES "CloudTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE', t, t || '_cloudTenantId_fkey');
    EXECUTE format('CREATE INDEX %I ON %I ("endCustomerId")', t || '_endCustomerId_idx', t);
    EXECUTE format('CREATE INDEX %I ON %I ("cloudTenantId")', t || '_cloudTenantId_idx', t);
  END LOOP;
END $$;

ALTER TABLE "Subscription" ADD COLUMN "cloudTenantId" UUID;
ALTER TABLE "Subscription" ADD COLUMN "oemSubscriptionId" TEXT;
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_cloudTenantId_fkey" FOREIGN KEY ("cloudTenantId") REFERENCES "CloudTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Subscription_cloudTenantId_idx" ON "Subscription"("cloudTenantId");
-- Microsoft's subscription id is one subscription in the organisation.
CREATE UNIQUE INDEX "Subscription_tenantId_oemSubscriptionId_key" ON "Subscription"("tenantId", "oemSubscriptionId");

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "CloudTenant" TO crm_app;
  END IF;
END $$;
