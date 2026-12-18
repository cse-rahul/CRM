-- Goods can leave stock when the invoice is issued (OrgSettings.stockOutOn = 'INVOICE') instead of on a delivery challan.
-- The invoice records the warehouse, each line the quantity and serials that left, and each serial the invoice.

ALTER TABLE "OrgSettings" ADD COLUMN "stockOutOn" TEXT NOT NULL DEFAULT 'DELIVERY';
ALTER TABLE "OrgSettings" ADD CONSTRAINT "OrgSettings_stockOutOn_check" CHECK ("stockOutOn" IN ('DELIVERY', 'INVOICE'));

ALTER TABLE "Invoice" ADD COLUMN "warehouseId" UUID;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InvoiceLine" ADD COLUMN "serials" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "shippedQty" DECIMAL(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_shippedQty_check" CHECK ("shippedQty" >= 0 AND "shippedQty" <= "quantity");

ALTER TABLE "Asset" ADD COLUMN "invoiceId" UUID;
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Asset_invoiceId_idx" ON "Asset"("invoiceId");
