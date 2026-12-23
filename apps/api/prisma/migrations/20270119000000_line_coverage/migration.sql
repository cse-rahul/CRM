-- Coverage on invoice lines: a hardware warranty, AMC, subscription or support period, entered by hand (from the
-- delivery or the invoice date, as the business decides). Feeds the warranty and renewals register.

ALTER TABLE "Product" ADD COLUMN "warrantyMonths" INTEGER;
ALTER TABLE "Product" ADD CONSTRAINT "Product_warrantyMonths_check" CHECK ("warrantyMonths" IS NULL OR "warrantyMonths" BETWEEN 1 AND 120);

ALTER TABLE "InvoiceLine" ADD COLUMN "coverageType" TEXT;
ALTER TABLE "InvoiceLine" ADD COLUMN "coverageStart" DATE;
ALTER TABLE "InvoiceLine" ADD COLUMN "coverageEnd" DATE;
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_coverageType_check"
  CHECK ("coverageType" IS NULL OR "coverageType" IN ('Warranty', 'AMC', 'Subscription', 'Support'));
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_coverage_dates_check"
  CHECK ("coverageStart" IS NULL OR "coverageEnd" IS NULL OR "coverageEnd" >= "coverageStart");
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_coverage_needs_type_check"
  CHECK ("coverageType" IS NOT NULL OR ("coverageStart" IS NULL AND "coverageEnd" IS NULL));
CREATE INDEX "InvoiceLine_tenantId_coverageEnd_idx" ON "InvoiceLine" ("tenantId", "coverageEnd") WHERE "coverageType" IS NOT NULL;

-- Lines of an issued invoice stay fixed, except their coverage: the warranty often starts on delivery, after issue.
CREATE OR REPLACE FUNCTION invoice_line_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - ARRAY['coverageType', 'coverageStart', 'coverageEnd']) = (to_jsonb(OLD) - ARRAY['coverageType', 'coverageStart', 'coverageEnd']) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM "Invoice" i WHERE i.id = coalesce(NEW."invoiceId", OLD."invoiceId") AND i.status <> 'Draft') THEN
    RAISE EXCEPTION 'Lines of an issued invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
