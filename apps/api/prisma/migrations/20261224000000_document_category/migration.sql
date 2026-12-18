-- Quotes, sales orders and invoices: what the document sells (Hardware, Software licences, AMC or Services) and,
-- for licences and AMC, one subscription start and end date that every recurring line on it follows.
ALTER TABLE "Quote" ADD COLUMN "category" TEXT, ADD COLUMN "subscriptionStart" DATE, ADD COLUMN "subscriptionEnd" DATE;
ALTER TABLE "SalesOrder" ADD COLUMN "category" TEXT, ADD COLUMN "subscriptionStart" DATE, ADD COLUMN "subscriptionEnd" DATE;
ALTER TABLE "Invoice" ADD COLUMN "category" TEXT, ADD COLUMN "subscriptionStart" DATE, ADD COLUMN "subscriptionEnd" DATE;

ALTER TABLE "Quote" ADD CONSTRAINT "Quote_category_check" CHECK ("category" IN ('Hardware', 'Software', 'AMC', 'Services'));
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_category_check" CHECK ("category" IN ('Hardware', 'Software', 'AMC', 'Services'));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_category_check" CHECK ("category" IN ('Hardware', 'Software', 'AMC', 'Services'));

ALTER TABLE "Quote" ADD CONSTRAINT "Quote_subscription_check" CHECK ("subscriptionEnd" IS NULL OR "subscriptionStart" IS NULL OR "subscriptionEnd" > "subscriptionStart");
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_subscription_check" CHECK ("subscriptionEnd" IS NULL OR "subscriptionStart" IS NULL OR "subscriptionEnd" > "subscriptionStart");
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_subscription_check" CHECK ("subscriptionEnd" IS NULL OR "subscriptionStart" IS NULL OR "subscriptionEnd" > "subscriptionStart");
