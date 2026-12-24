-- What a deal sells, and whose licences a Software product, deal or document is.
ALTER TABLE "Deal" ADD COLUMN "category" TEXT, ADD COLUMN "licencePublisher" TEXT;
ALTER TABLE "Product" ADD COLUMN "licencePublisher" TEXT;
ALTER TABLE "Quote" ADD COLUMN "licencePublisher" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "licencePublisher" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "licencePublisher" TEXT;

-- Software products whose brand says Microsoft are Microsoft licences.
UPDATE "Product" SET "licencePublisher" = 'Microsoft'
 WHERE "category" = 'Software' AND "vendorName" ILIKE '%microsoft%';

-- Until now a tenant meant Microsoft licences. A category already chosen is kept.
UPDATE "Deal" SET "licencePublisher" = 'Microsoft', "category" = COALESCE("category", 'Software') WHERE "cloudTenantId" IS NOT NULL;
UPDATE "Quote" SET "licencePublisher" = 'Microsoft', "category" = COALESCE("category", 'Software') WHERE "cloudTenantId" IS NOT NULL;
UPDATE "SalesOrder" SET "licencePublisher" = 'Microsoft', "category" = COALESCE("category", 'Software') WHERE "cloudTenantId" IS NOT NULL;
UPDATE "Invoice" SET "licencePublisher" = 'Microsoft', "category" = COALESCE("category", 'Software') WHERE "cloudTenantId" IS NOT NULL;

-- Products on a subscription that has Microsoft's subscription id or a tenant are Microsoft's.
UPDATE "Product" p SET "licencePublisher" = 'Microsoft'
 WHERE p."licencePublisher" IS NULL AND p."category" = 'Software'
   AND EXISTS (SELECT 1 FROM "Subscription" s WHERE s."productId" = p."id" AND (s."cloudTenantId" IS NOT NULL OR s."oemSubscriptionId" IS NOT NULL));
