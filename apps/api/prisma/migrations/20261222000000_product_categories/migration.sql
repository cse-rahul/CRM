-- Product categories (Hardware, Software, AMC, Services), prices per billing term, and the billing term on each line.

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "annualPrice" DECIMAL(14,2),
ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'Hardware',
ADD COLUMN     "monthlyPrice" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN     "billingTerm" TEXT;
ALTER TABLE "SalesOrderLine" ADD COLUMN     "billingTerm" TEXT;
ALTER TABLE "InvoiceLine" ADD COLUMN     "billingTerm" TEXT;

-- Lines that already bill a recurring product keep the period they were sold with.
UPDATE "QuoteLine" l SET "billingTerm" = CASE p."billingFrequency" WHEN 'Yearly' THEN 'Annual' ELSE p."billingFrequency" END
  FROM "Product" p WHERE l."productId" = p.id AND l."serviceStart" IS NOT NULL AND p."billingFrequency" IS NOT NULL;
UPDATE "SalesOrderLine" l SET "billingTerm" = CASE p."billingFrequency" WHEN 'Yearly' THEN 'Annual' ELSE p."billingFrequency" END
  FROM "Product" p WHERE l."productId" = p.id AND l."serviceStart" IS NOT NULL AND p."billingFrequency" IS NOT NULL;
UPDATE "InvoiceLine" l SET "billingTerm" = CASE p."billingFrequency" WHEN 'Yearly' THEN 'Annual' ELSE p."billingFrequency" END
  FROM "Product" p WHERE l."productId" = p.id AND l."serviceStart" IS NOT NULL AND p."billingFrequency" IS NOT NULL;

-- Existing products: recurring ones become Software with a price for their term; the rest Hardware (goods) or Services.
UPDATE "Product" SET
  "category" = 'Software',
  "monthlyPrice" = CASE WHEN "billingFrequency" = 'Monthly' THEN "unitPrice" END,
  "annualPrice" = CASE "billingFrequency"
    WHEN 'Monthly' THEN NULL WHEN 'Quarterly' THEN "unitPrice" * 4 WHEN 'Half-yearly' THEN "unitPrice" * 2 ELSE "unitPrice" END,
  "unitPrice" = CASE "billingFrequency"
    WHEN 'Quarterly' THEN "unitPrice" * 4 WHEN 'Half-yearly' THEN "unitPrice" * 2 ELSE "unitPrice" END,
  "billingFrequency" = CASE WHEN "billingFrequency" = 'Monthly' THEN 'Monthly' ELSE 'Annual' END
WHERE "billingType" = 'Recurring';
UPDATE "Product" SET "category" = CASE WHEN "productType" = 'GOODS' THEN 'Hardware' ELSE 'Services' END
WHERE "billingType" <> 'Recurring';

ALTER TABLE "Product" ADD CONSTRAINT "Product_category_check" CHECK ("category" IN ('Hardware', 'Software', 'AMC', 'Services'));
