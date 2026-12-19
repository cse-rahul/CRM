-- An organisation's values of a standard picklist: a shared set (leadSource, salutation) or <MODULE>.<field>.
CREATE TABLE "PicklistSet" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "values" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    CONSTRAINT "PicklistSet_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PicklistSet_tenantId_key_key" ON "PicklistSet"("tenantId", "key");
ALTER TABLE "PicklistSet" ADD CONSTRAINT "PicklistSet_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PicklistSet" ADD CONSTRAINT "PicklistSet_values_present" CHECK (cardinality("values") > 0);

-- Each organisation sees only its own picklists.
ALTER TABLE "PicklistSet" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PicklistSet" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PicklistSet"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
