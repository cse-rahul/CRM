-- Back-to-back buying: a purchase order line remembers the sales order line it buys for, so an order is not
-- bought twice and vendor-wise sales and margins can be reported.
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "salesOrderLineId" UUID;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_salesOrderLineId_fkey"
  FOREIGN KEY ("salesOrderLineId") REFERENCES "SalesOrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "PurchaseOrderLine_salesOrderLineId_idx" ON "PurchaseOrderLine"("salesOrderLineId");
