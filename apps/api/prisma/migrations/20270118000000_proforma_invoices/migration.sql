-- Proforma invoices: an invoice row of type Proforma, numbered from its own series (PI…), never a tax invoice.
-- It goes Draft → Sent (numbered) → Converted (a tax invoice was made from it) or Cancelled, so it never reaches
-- Issued or Paid and no revenue, licence or stock flow counts it.
ALTER TYPE "DocumentType" ADD VALUE IF NOT EXISTS 'PROFORMA_INVOICE';

ALTER TABLE "Invoice" ADD COLUMN "invoiceType" TEXT NOT NULL DEFAULT 'Tax invoice';
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_invoiceType_check" CHECK ("invoiceType" IN ('Tax invoice', 'Proforma'));
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_proforma_status_check" CHECK (
  ("invoiceType" = 'Proforma' AND status IN ('Draft', 'Sent', 'Converted', 'Cancelled'))
  OR ("invoiceType" = 'Tax invoice' AND status IN ('Draft', 'Issued', 'Paid', 'Cancelled')));
-- A tax invoice made from a proforma.
ALTER TABLE "Invoice" ADD COLUMN "proformaId" UUID;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_proformaId_fkey" FOREIGN KEY ("proformaId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Invoice_proformaId_idx" ON "Invoice"("proformaId");
CREATE INDEX "Invoice_tenantId_invoiceType_idx" ON "Invoice"("tenantId", "invoiceType");

-- Sent proformas are fixed like issued invoices (the line trigger already refuses changes once not Draft).
CREATE OR REPLACE FUNCTION invoice_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'Draft' THEN
      RAISE EXCEPTION 'Issued invoice % cannot be deleted', OLD.number USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'Draft' AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
    OR NEW."accountId" IS DISTINCT FROM OLD."accountId" OR NEW."invoiceDate" IS DISTINCT FROM OLD."invoiceDate"
    OR NEW."customerGstin" IS DISTINCT FROM OLD."customerGstin" OR NEW."placeOfSupply" IS DISTINCT FROM OLD."placeOfSupply"
    OR NEW."taxMode" IS DISTINCT FROM OLD."taxMode" OR NEW."supplyType" IS DISTINCT FROM OLD."supplyType"
    OR NEW."subTotal" IS DISTINCT FROM OLD."subTotal" OR NEW."discountTotal" IS DISTINCT FROM OLD."discountTotal"
    OR NEW."taxableTotal" IS DISTINCT FROM OLD."taxableTotal" OR NEW."cgstTotal" IS DISTINCT FROM OLD."cgstTotal"
    OR NEW."sgstTotal" IS DISTINCT FROM OLD."sgstTotal" OR NEW."igstTotal" IS DISTINCT FROM OLD."igstTotal"
    OR NEW."taxTotal" IS DISTINCT FROM OLD."taxTotal" OR NEW."grandTotal" IS DISTINCT FROM OLD."grandTotal"
    OR NEW."billingAddress" IS DISTINCT FROM OLD."billingAddress" OR NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt"
    OR NEW."invoiceType" IS DISTINCT FROM OLD."invoiceType" OR NEW."proformaId" IS DISTINCT FROM OLD."proformaId")
  THEN
    RAISE EXCEPTION 'Issued invoice % cannot change its type, tax, amount or party fields', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

