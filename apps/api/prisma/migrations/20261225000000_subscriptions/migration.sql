-- Customer subscriptions with a seat ledger, upsell / cross-sell / renewal deals, licence-change lines on quotes,
-- orders and invoices, and quote versions with a PDF snapshot.
-- AlterTable
ALTER TABLE "Deal" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'NEW',
ADD COLUMN     "parentDealId" UUID,
ADD COLUMN     "requestKey" TEXT,
ADD COLUMN     "subscriptionId" UUID;
-- AlterTable
ALTER TABLE "InvoiceLine" ADD COLUMN     "orderLineId" UUID,
ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "subscriptionAction" TEXT,
ADD COLUMN     "subscriptionId" UUID;
-- AlterTable
ALTER TABLE "OrgSettings" ADD COLUMN     "seatApplyOn" TEXT NOT NULL DEFAULT 'INVOICE_ISSUED';
-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "subscriptionAction" TEXT,
ADD COLUMN     "subscriptionId" UUID;
-- AlterTable
ALTER TABLE "SalesOrderLine" ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "subscriptionAction" TEXT,
ADD COLUMN     "subscriptionId" UUID;
-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "productId" UUID,
    "dealId" UUID,
    "salesOrderLineId" UUID,
    "name" TEXT NOT NULL,
    "billingCycle" TEXT NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "discountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2) NOT NULL,
    "hsnSac" TEXT,
    "seats" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "SubscriptionChange" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "seatsDelta" INTEGER NOT NULL,
    "seatsAfter" INTEGER,
    "effectiveDate" DATE NOT NULL,
    "endDateAfter" DATE,
    "prorationDays" INTEGER,
    "cycleDays" INTEGER,
    "amount" DECIMAL(16,2) NOT NULL,
    "dealId" UUID,
    "invoiceId" UUID,
    "invoiceLineId" UUID,
    "appliedAt" TIMESTAMP(3),
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SubscriptionChange_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "QuoteVersion" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "pdf" BYTEA NOT NULL,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuoteVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Subscription_salesOrderLineId_key" ON "Subscription"("salesOrderLineId");
CREATE INDEX "Subscription_tenantId_accountId_idx" ON "Subscription"("tenantId", "accountId");
CREATE INDEX "Subscription_dealId_idx" ON "Subscription"("dealId");
CREATE INDEX "Subscription_tenantId_endDate_idx" ON "Subscription"("tenantId", "endDate");
CREATE UNIQUE INDEX "SubscriptionChange_invoiceLineId_key" ON "SubscriptionChange"("invoiceLineId");
CREATE INDEX "SubscriptionChange_subscriptionId_createdAt_idx" ON "SubscriptionChange"("subscriptionId", "createdAt");
CREATE INDEX "SubscriptionChange_invoiceId_idx" ON "SubscriptionChange"("invoiceId");
CREATE UNIQUE INDEX "QuoteVersion_quoteId_revision_key" ON "QuoteVersion"("quoteId", "revision");
CREATE INDEX "Deal_parentDealId_idx" ON "Deal"("parentDealId");
CREATE UNIQUE INDEX "Deal_tenantId_requestKey_key" ON "Deal"("tenantId", "requestKey");
-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_parentDealId_fkey" FOREIGN KEY ("parentDealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "QuoteLine" ADD CONSTRAINT "QuoteLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "SalesOrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "SubscriptionChange" ADD CONSTRAINT "SubscriptionChange_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Allowed values and sane numbers.
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_kind_check" CHECK ("kind" IN ('NEW', 'UPSELL', 'CROSS_SELL', 'RENEWAL'));
ALTER TABLE "OrgSettings" ADD CONSTRAINT "OrgSettings_seatApplyOn_check" CHECK ("seatApplyOn" IN ('INVOICE_ISSUED', 'PAYMENT_CONFIRMED'));
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_cycle_check" CHECK ("billingCycle" IN ('MONTHLY', 'ANNUAL'));
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_status_check" CHECK ("status" IN ('ACTIVE', 'CANCELLED'));
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_seats_check" CHECK ("seats" >= 0);
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_term_check" CHECK ("endDate" >= "startDate");
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_price_check" CHECK ("unitPrice" >= 0);
ALTER TABLE "SubscriptionChange" ADD CONSTRAINT "SubscriptionChange_type_check" CHECK ("type" IN ('NEW', 'ADD_SEATS', 'RENEWAL'));
ALTER TABLE "QuoteLine" ADD CONSTRAINT "QuoteLine_subscriptionAction_check" CHECK ("subscriptionAction" IN ('ADD_SEATS', 'RENEWAL'));
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_subscriptionAction_check" CHECK ("subscriptionAction" IN ('ADD_SEATS', 'RENEWAL'));
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_subscriptionAction_check" CHECK ("subscriptionAction" IN ('ADD_SEATS', 'RENEWAL'));
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_revision_check" CHECK ("revision" >= 1);
ALTER TABLE "QuoteVersion" ADD CONSTRAINT "QuoteVersion_pdf_size" CHECK (octet_length("pdf") <= 5242880);

-- Backfill: every licence already sold on a confirmed or delivered order becomes a subscription, with the licences
-- its confirmed add-on orders added. (Until now licences counted from order confirmation; from here on they count
-- when the invoice is issued.)
INSERT INTO "Subscription" (id, "tenantId", "accountId", "productId", "dealId", "salesOrderLineId", name, "billingCycle",
  "unitPrice", "discountPercent", "taxRate", "hsnSac", seats, "startDate", "endDate", status, "updatedAt")
SELECT gen_random_uuid(), l."tenantId", so."accountId", l."productId", so."dealId", l.id, coalesce(p.name, l.description),
  CASE WHEN l."billingTerm" = 'Monthly' THEN 'MONTHLY' ELSE 'ANNUAL' END,
  l."unitPrice", l."discountPercent", l."taxRate", l."hsnSac",
  floor(l.quantity + coalesce((
    SELECT sum(a.quantity) FROM "SalesOrderLine" a JOIN "SalesOrder" ao ON ao.id = a."salesOrderId"
    WHERE a."parentLineId" = l.id AND ao."deletedAt" IS NULL AND ao.status IN ('Confirmed', 'Delivered')
  ), 0))::int,
  l."serviceStart", l."termEnd", 'ACTIVE', now()
FROM "SalesOrderLine" l
JOIN "SalesOrder" so ON so.id = l."salesOrderId"
LEFT JOIN "Product" p ON p.id = l."productId"
WHERE l."parentLineId" IS NULL AND l."serviceStart" IS NOT NULL AND l."termEnd" IS NOT NULL
  AND so."deletedAt" IS NULL AND so.status IN ('Confirmed', 'Delivered') AND so."orderType" <> 'Add-on';

INSERT INTO "SubscriptionChange" (id, "tenantId", "subscriptionId", type, "seatsDelta", "seatsAfter", "effectiveDate", amount, "appliedAt")
SELECT gen_random_uuid(), s."tenantId", s.id, 'NEW', s.seats, s.seats, s."startDate", 0, now() FROM "Subscription" s;

-- Each organisation sees only its own rows.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Subscription', 'SubscriptionChange', 'QuoteVersion'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())', t);
  END LOOP;
END $$;

-- The ledger and quote versions are append-only for the app.
REVOKE UPDATE, DELETE ON "SubscriptionChange" FROM crm_app;
GRANT UPDATE ("appliedAt", "seatsAfter") ON "SubscriptionChange" TO crm_app;
REVOKE UPDATE, DELETE ON "QuoteVersion" FROM crm_app;

-- Audit trail for subscriptions and their ledger.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "Subscription" FOR EACH ROW EXECUTE FUNCTION audit_row('SUBSCRIPTION', 'id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "SubscriptionChange" FOR EACH ROW EXECUTE FUNCTION audit_row('SUBSCRIPTION', 'subscriptionId');
