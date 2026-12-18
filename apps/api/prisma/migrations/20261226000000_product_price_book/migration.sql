-- Price book: a price per user per month for each billing term (Monthly, Quarterly, Half-yearly, Annual).
-- A line on a term is priced at that rate × the months in one period. Replaces monthlyPrice (per month) and annualPrice (per year).

ALTER TABLE "Product"
ADD COLUMN     "priceMonthly" DECIMAL(14,2),
ADD COLUMN     "priceQuarterly" DECIMAL(14,2),
ADD COLUMN     "priceHalfYearly" DECIMAL(14,2),
ADD COLUMN     "priceAnnual" DECIMAL(14,2);

-- The monthly price was already per month; the annual price was per year, so it becomes a monthly rate.
UPDATE "Product" SET
  "priceMonthly" = "monthlyPrice",
  "priceAnnual" = ROUND("annualPrice" / 12, 2);

ALTER TABLE "Product" DROP COLUMN "monthlyPrice", DROP COLUMN "annualPrice";

ALTER TABLE "Product" ADD CONSTRAINT "Product_price_book_check" CHECK (
  ("priceMonthly" IS NULL OR "priceMonthly" >= 0) AND ("priceQuarterly" IS NULL OR "priceQuarterly" >= 0)
  AND ("priceHalfYearly" IS NULL OR "priceHalfYearly" >= 0) AND ("priceAnnual" IS NULL OR "priceAnnual" >= 0));

-- Subscriptions may now bill quarterly or half-yearly.
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_cycle_check";
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_cycle_check" CHECK ("billingCycle" IN ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL'));
