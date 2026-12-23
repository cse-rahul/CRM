-- Conveyance claims. A person claims the kilometres of their ended field days in a period at the organisation's rate
-- for the vehicle of each day; the rates and kilometres are copied into the claim, so a later change of rate or of a
-- day does not change a claim already made. A manager above the person (or an admin who manages users) approves or
-- rejects it; an admin marks it paid. A rejected or withdrawn claim frees its days to be claimed again.

ALTER TABLE "OrgSettings" ADD COLUMN "conveyanceRates" JSONB NOT NULL
  DEFAULT '{"Two-wheeler": "4.00", "Four-wheeler": "10.00", "Public transport": "0.00", "Company vehicle": "0.00"}';

CREATE TABLE "ConveyanceClaim" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Submitted',
    -- Each day claimed: field day id, date, vehicle, km, rate and amount, as they were when claimed.
    "lines" JSONB NOT NULL DEFAULT '[]',
    "totalKm" DECIMAL(10,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "paidById" UUID,
    "paidAt" TIMESTAMP(3),
    "paymentReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ConveyanceClaim_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ConveyanceClaim_status_check" CHECK ("status" IN ('Submitted', 'Approved', 'Rejected', 'Paid')),
    CONSTRAINT "ConveyanceClaim_period_check" CHECK ("fromDate" <= "toDate"),
    CONSTRAINT "ConveyanceClaim_amount_check" CHECK ("totalKm" >= 0 AND "amount" >= 0),
    CONSTRAINT "ConveyanceClaim_decided_check" CHECK ("status" = 'Submitted' OR "decidedAt" IS NOT NULL),
    CONSTRAINT "ConveyanceClaim_paid_check" CHECK (("status" = 'Paid') = ("paidAt" IS NOT NULL))
);
ALTER TABLE "ConveyanceClaim" ADD CONSTRAINT "ConveyanceClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ConveyanceClaim" ADD CONSTRAINT "ConveyanceClaim_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ConveyanceClaim" ADD CONSTRAINT "ConveyanceClaim_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "ConveyanceClaim_tenantId_userId_idx" ON "ConveyanceClaim"("tenantId", "userId");
CREATE INDEX "ConveyanceClaim_tenantId_status_idx" ON "ConveyanceClaim"("tenantId", "status");
ALTER TABLE "FieldDay" ADD CONSTRAINT "FieldDay_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ConveyanceClaim"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "FieldDay_claimId_idx" ON "FieldDay"("claimId") WHERE "claimId" IS NOT NULL;

ALTER TABLE "ConveyanceClaim" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConveyanceClaim" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ConveyanceClaim" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ConveyanceClaim" TO crm_app;
  END IF;
END $$;
