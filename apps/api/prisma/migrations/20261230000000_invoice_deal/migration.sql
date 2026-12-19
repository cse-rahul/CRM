-- An invoice links to its deal, so a deal lists every invoice raised for it.
ALTER TABLE "Invoice" ADD COLUMN "dealId" UUID;
CREATE INDEX "Invoice_dealId_idx" ON "Invoice"("dealId");
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing invoices take the deal of their sales order, else of their quote (the link is not a locked field of an issued invoice).
UPDATE "Invoice" i SET "dealId" = o."dealId"
  FROM "SalesOrder" o WHERE o.id = i."salesOrderId" AND o."dealId" IS NOT NULL AND i."dealId" IS NULL;
UPDATE "Invoice" i SET "dealId" = q."dealId"
  FROM "Quote" q WHERE q.id = i."quoteId" AND q."dealId" IS NOT NULL AND i."dealId" IS NULL;
