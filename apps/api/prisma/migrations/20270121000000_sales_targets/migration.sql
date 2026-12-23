-- Sales targets: per user, per month or per financial-year quarter, against what the user invoiced
-- (issued and paid tax invoices they own), on taxable value or grand total as the organisation chooses.

CREATE TABLE "SalesTarget" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "periodType" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SalesTarget_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SalesTarget_periodType_check" CHECK ("periodType" IN ('Month', 'Quarter')),
    CONSTRAINT "SalesTarget_amount_check" CHECK ("amount" >= 0),
    -- A month starts on the 1st; a quarter of the April–March year starts in April, July, October or January.
    CONSTRAINT "SalesTarget_periodStart_check" CHECK (
      extract(day FROM "periodStart") = 1
      AND ("periodType" = 'Month' OR extract(month FROM "periodStart") IN (1, 4, 7, 10)))
);
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "SalesTarget_tenantId_userId_periodType_periodStart_key" ON "SalesTarget"("tenantId", "userId", "periodType", "periodStart");
CREATE INDEX "SalesTarget_tenantId_periodStart_idx" ON "SalesTarget"("tenantId", "periodStart");

ALTER TABLE "SalesTarget" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalesTarget" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SalesTarget" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

ALTER TABLE "OrgSettings" ADD COLUMN "targetBasis" TEXT NOT NULL DEFAULT 'TAXABLE';
ALTER TABLE "OrgSettings" ADD CONSTRAINT "OrgSettings_targetBasis_check" CHECK ("targetBasis" IN ('TAXABLE', 'GRAND_TOTAL'));

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "SalesTarget" TO crm_app;
  END IF;
END $$;
