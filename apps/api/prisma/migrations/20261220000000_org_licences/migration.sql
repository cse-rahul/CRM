-- DropForeignKey
ALTER TABLE "InvoiceLine" DROP CONSTRAINT "InvoiceLine_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "QuoteLine" DROP CONSTRAINT "QuoteLine_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "SalesOrderLine" DROP CONSTRAINT "SalesOrderLine_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_accountId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_contactId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_entityId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_ownerId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_productId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_salesOrderId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_territoryId_fkey";

-- DropForeignKey
ALTER TABLE "SubscriptionBillingRun" DROP CONSTRAINT "SubscriptionBillingRun_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "SubscriptionChange" DROP CONSTRAINT "SubscriptionChange_subscriptionId_fkey";
















-- AlterTable
ALTER TABLE "InvoiceLine" DROP COLUMN "subscriptionId",
ADD COLUMN     "parentLineId" UUID;

-- AlterTable
ALTER TABLE "QuoteLine" DROP COLUMN "subscriptionId";

-- AlterTable
ALTER TABLE "SalesOrderLine" DROP COLUMN "subscriptionId",
ADD COLUMN     "parentLineId" UUID;

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "seats" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "subscriptionEndsAt" TIMESTAMP(3),
ADD COLUMN     "subscriptionStartsAt" TIMESTAMP(3);

-- DropTable
DROP TABLE "Subscription";

-- DropTable
DROP TABLE "SubscriptionBillingRun";

-- DropTable
DROP TABLE "SubscriptionChange";


CREATE INDEX "SalesOrderLine_parentLineId_idx" ON "SalesOrderLine"("parentLineId");

-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_parentLineId_fkey" FOREIGN KEY ("parentLineId") REFERENCES "SalesOrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_parentLineId_fkey" FOREIGN KEY ("parentLineId") REFERENCES "SalesOrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─────────────── Hand-written ───────────────

CREATE INDEX "InvoiceLine_parentLineId_idx" ON "InvoiceLine"("parentLineId");

-- Customer licences are now plain sales order lines; the separate subscription module is gone.
DELETE FROM "ProfileModulePermission" WHERE "module" = 'SUBSCRIPTION';
DELETE FROM "ProfileFieldPermission" WHERE "module" = 'SUBSCRIPTION';
DELETE FROM "SearchDocument" WHERE "module" = 'SUBSCRIPTION';

-- Every organisation starts with enough licences for the users it already has.
UPDATE "Tenant" t SET "seats" = GREATEST(10, (
  SELECT count(*) FROM "User" u WHERE u."tenantId" = t."id" AND u."status" IN ('ACTIVE', 'INVITED')
));
