-- Purchasing, inventory, serial numbers and subscriptions (licences).
-- Tables come from the Prisma schema diff; the rules (RLS, audit, search, stock ledger) follow below.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentType" ADD VALUE 'PURCHASE_ORDER';
ALTER TYPE "DocumentType" ADD VALUE 'GOODS_RECEIPT';
ALTER TYPE "DocumentType" ADD VALUE 'DELIVERY_CHALLAN';














-- AlterTable
ALTER TABLE "InvoiceLine" ADD COLUMN     "prorata" JSONB,
ADD COLUMN     "serviceEnd" DATE,
ADD COLUMN     "serviceStart" DATE,
ADD COLUMN     "subscriptionId" UUID,
ADD COLUMN     "termEnd" DATE;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "billingFrequency" TEXT,
ADD COLUMN     "billingType" TEXT NOT NULL DEFAULT 'One-time',
ADD COLUMN     "preferredVendorId" UUID,
ADD COLUMN     "purchasePrice" DECIMAL(14,2),
ADD COLUMN     "reductionPolicy" TEXT,
ADD COLUMN     "reorderLevel" DECIMAL(14,3),
ADD COLUMN     "stockOnHand" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "termMonths" INTEGER,
ADD COLUMN     "trackInventory" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "trackSerial" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN     "prorata" JSONB,
ADD COLUMN     "serviceEnd" DATE,
ADD COLUMN     "serviceStart" DATE,
ADD COLUMN     "subscriptionId" UUID,
ADD COLUMN     "termEnd" DATE;

-- AlterTable
ALTER TABLE "SalesOrder" ADD COLUMN     "orderType" TEXT NOT NULL DEFAULT 'New',
ADD COLUMN     "parentOrderId" UUID;

-- AlterTable
ALTER TABLE "SalesOrderLine" ADD COLUMN     "deliveredQty" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "prorata" JSONB,
ADD COLUMN     "serviceEnd" DATE,
ADD COLUMN     "serviceStart" DATE,
ADD COLUMN     "subscriptionId" UUID,
ADD COLUMN     "termEnd" DATE;

-- CreateTable
CREATE TABLE "Vendor" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "contactPerson" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "website" TEXT,
    "gstin" TEXT,
    "pan" TEXT,
    "billingStateCode" TEXT,
    "billingAddress" JSONB,
    "paymentTermsDays" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "address" JSONB,
    "stateCode" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockLevel" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "onHand" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockLevel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "balance" DECIMAL(14,3) NOT NULL,
    "movementDate" DATE NOT NULL,
    "refModule" TEXT,
    "refId" UUID,
    "refNumber" TEXT,
    "reason" TEXT,
    "serials" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "entityId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "salesOrderId" UUID,
    "warehouseId" UUID,
    "poDate" DATE NOT NULL,
    "expectedDelivery" DATE,
    "vendorReference" TEXT,
    "vendorGstin" TEXT,
    "vendorStateCode" TEXT,
    "placeOfSupply" TEXT,
    "taxMode" TEXT,
    "supplyType" TEXT,
    "subTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "taxableTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "cgstTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "sgstTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "igstTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "terms" TEXT,
    "notes" TEXT,
    "ownerId" UUID NOT NULL,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID,
    "description" TEXT NOT NULL,
    "hsnSac" TEXT,
    "isService" BOOLEAN NOT NULL DEFAULT true,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "discountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2) NOT NULL,
    "taxable" DECIMAL(16,2) NOT NULL,
    "cgst" DECIMAL(16,2) NOT NULL,
    "sgst" DECIMAL(16,2) NOT NULL,
    "igst" DECIMAL(16,2) NOT NULL,
    "total" DECIMAL(16,2) NOT NULL,
    "receivedQty" DECIMAL(14,3) NOT NULL DEFAULT 0,

    CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoodsReceipt" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "entityId" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "receivedDate" DATE NOT NULL,
    "notes" TEXT,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoodsReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoodsReceiptLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "purchaseOrderLineId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "serials" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "GoodsReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Delivery" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "entityId" UUID NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "deliveryDate" DATE NOT NULL,
    "notes" TEXT,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "deliveryId" UUID NOT NULL,
    "salesOrderLineId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "serials" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "DeliveryLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "serialNumber" TEXT NOT NULL,
    "productId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'In stock',
    "warehouseId" UUID,
    "vendorId" UUID,
    "purchaseOrderId" UUID,
    "goodsReceiptId" UUID,
    "receivedDate" DATE,
    "accountId" UUID,
    "salesOrderId" UUID,
    "deliveryId" UUID,
    "deliveredDate" DATE,
    "warrantyEnd" DATE,
    "notes" TEXT,
    "ownerId" UUID NOT NULL,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "accountId" UUID NOT NULL,
    "contactId" UUID,
    "entityId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "salesOrderId" UUID,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "discountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2) NOT NULL,
    "hsnSac" TEXT,
    "billingFrequency" TEXT NOT NULL,
    "termStart" DATE NOT NULL,
    "termEnd" DATE NOT NULL,
    "currentPeriodStart" DATE NOT NULL,
    "currentPeriodEnd" DATE NOT NULL,
    "nextBillingDate" DATE,
    "autoRenew" BOOLEAN NOT NULL DEFAULT true,
    "reductionPolicy" TEXT,
    "notes" TEXT,
    "ownerId" UUID NOT NULL,
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionChange" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "qtyBefore" DECIMAL(14,3) NOT NULL,
    "qtyChange" DECIMAL(14,3) NOT NULL,
    "qtyAfter" DECIMAL(14,3) NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "amount" DECIMAL(16,2),
    "prorata" JSONB,
    "salesOrderId" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionBillingRun" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "invoiceId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionBillingRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Vendor_tenantId_ownerId_idx" ON "Vendor"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Vendor_tenantId_deletedAt_idx" ON "Vendor"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Vendor_tenantId_createdAt_idx" ON "Vendor"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_tenantId_name_key" ON "Warehouse"("tenantId", "name");

-- CreateIndex
CREATE INDEX "StockLevel_tenantId_idx" ON "StockLevel"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StockLevel_productId_warehouseId_key" ON "StockLevel"("productId", "warehouseId");

-- CreateIndex
CREATE INDEX "StockMovement_tenantId_productId_createdAt_idx" ON "StockMovement"("tenantId", "productId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_tenantId_createdAt_idx" ON "StockMovement"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantId_ownerId_idx" ON "PurchaseOrder"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantId_deletedAt_idx" ON "PurchaseOrder"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantId_createdAt_idx" ON "PurchaseOrder"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_entityId_number_key" ON "PurchaseOrder"("entityId", "number");

-- CreateIndex
CREATE INDEX "PurchaseOrderLine_purchaseOrderId_idx" ON "PurchaseOrderLine"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "GoodsReceipt_purchaseOrderId_idx" ON "GoodsReceipt"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "GoodsReceipt_entityId_number_key" ON "GoodsReceipt"("entityId", "number");

-- CreateIndex
CREATE INDEX "GoodsReceiptLine_receiptId_idx" ON "GoodsReceiptLine"("receiptId");

-- CreateIndex
CREATE INDEX "Delivery_salesOrderId_idx" ON "Delivery"("salesOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_entityId_number_key" ON "Delivery"("entityId", "number");

-- CreateIndex
CREATE INDEX "DeliveryLine_deliveryId_idx" ON "DeliveryLine"("deliveryId");

-- CreateIndex
CREATE INDEX "Asset_tenantId_ownerId_idx" ON "Asset"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Asset_tenantId_deletedAt_idx" ON "Asset"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Asset_tenantId_createdAt_idx" ON "Asset"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_tenantId_productId_serialNumber_key" ON "Asset"("tenantId", "productId", "serialNumber");

-- CreateIndex
CREATE INDEX "Subscription_tenantId_ownerId_idx" ON "Subscription"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Subscription_tenantId_deletedAt_idx" ON "Subscription"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Subscription_tenantId_nextBillingDate_idx" ON "Subscription"("tenantId", "nextBillingDate");

-- CreateIndex
CREATE INDEX "SubscriptionChange_subscriptionId_idx" ON "SubscriptionChange"("subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionBillingRun_subscriptionId_periodStart_key" ON "SubscriptionBillingRun"("subscriptionId", "periodStart");

-- CreateIndex

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_preferredVendorId_fkey" FOREIGN KEY ("preferredVendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteLine" ADD CONSTRAINT "QuoteLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLevel" ADD CONSTRAINT "StockLevel_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLevel" ADD CONSTRAINT "StockLevel_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceipt" ADD CONSTRAINT "GoodsReceipt_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceipt" ADD CONSTRAINT "GoodsReceipt_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceipt" ADD CONSTRAINT "GoodsReceipt_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "GoodsReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLine" ADD CONSTRAINT "DeliveryLine_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLine" ADD CONSTRAINT "DeliveryLine_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "SalesOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLine" ADD CONSTRAINT "DeliveryLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "GoodsReceipt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionChange" ADD CONSTRAINT "SubscriptionChange_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionBillingRun" ADD CONSTRAINT "SubscriptionBillingRun_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─────────────────────────── Row-level security ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Vendor', 'Warehouse', 'StockLevel', 'StockMovement', 'PurchaseOrder', 'PurchaseOrderLine',
                           'GoodsReceipt', 'GoodsReceiptLine', 'Delivery', 'DeliveryLine', 'Asset',
                           'Subscription', 'SubscriptionChange', 'SubscriptionBillingRun']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())', t);
  END LOOP;
END $$;

-- ─────────────────────────── Audit ───────────────────────────
-- Receipts and deliveries show on their order's timeline. The stock ledger is its own history.

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('Vendor', 'VENDOR', 'id'),
      ('Warehouse', 'INVENTORY', 'id'),
      ('PurchaseOrder', 'PURCHASE_ORDER', 'id'),
      ('PurchaseOrderLine', 'PURCHASE_ORDER', 'purchaseOrderId'),
      ('GoodsReceipt', 'PURCHASE_ORDER', 'purchaseOrderId'),
      ('Delivery', 'SALES_ORDER', 'salesOrderId'),
      ('Asset', 'ASSET', 'id'),
      ('Subscription', 'SUBSCRIPTION', 'id'),
      ('SubscriptionChange', 'SUBSCRIPTION', 'subscriptionId')
    ) AS v(tbl, module, id_col)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%L, %L)',
      t.tbl, t.module, t.id_col);
  END LOOP;
END $$;

-- ─────────────────────────── Search index ───────────────────────────

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('Vendor', 'VENDOR', 'name', 'code,gstin,email,phone,contactPerson'),
      ('PurchaseOrder', 'PURCHASE_ORDER', 'number,subject', 'vendorGstin,status,vendorReference'),
      ('Subscription', 'SUBSCRIPTION', 'name', 'status,billingFrequency'),
      ('Asset', 'ASSET', 'serialNumber', 'status')
    ) AS v(tbl, module, title_cols, field_cols)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER search_index AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION search_index_generic(%L, %L, %L)',
      t.tbl, t.module, t.title_cols, t.field_cols);
  END LOOP;
END $$;

CREATE INDEX "Vendor_name_trgm_idx" ON "Vendor" USING gin (name gin_trgm_ops);
CREATE INDEX "Asset_serialNumber_trgm_idx" ON "Asset" USING gin ("serialNumber" gin_trgm_ops);
CREATE INDEX "Subscription_name_trgm_idx" ON "Subscription" USING gin (name gin_trgm_ops);

-- ─────────────────────────── Stock rules ───────────────────────────
-- Stock never goes below zero, and the ledger is append-only: corrections are new adjustments.

ALTER TABLE "StockLevel" ADD CONSTRAINT "StockLevel_onHand_nonnegative" CHECK ("onHand" >= 0);
ALTER TABLE "Product" ADD CONSTRAINT "Product_stockOnHand_nonnegative" CHECK ("stockOnHand" >= 0);
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_received_within_ordered" CHECK ("receivedQty" >= 0 AND "receivedQty" <= quantity);
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_delivered_within_ordered" CHECK ("deliveredQty" >= 0 AND "deliveredQty" <= quantity);
CREATE UNIQUE INDEX "Warehouse_one_default_idx" ON "Warehouse" ("tenantId") WHERE "isDefault";

CREATE OR REPLACE FUNCTION stock_movement_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Stock movements cannot be changed or deleted; post an adjustment instead' USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER stock_movement_append_only BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_append_only();

-- ─────────────────────────── Existing organisations ───────────────────────────

INSERT INTO "Warehouse" (id, "tenantId", name, code, "isDefault", "updatedAt")
SELECT gen_random_uuid(), t.id, 'Main warehouse', 'MAIN', true, now() FROM "Tenant" t;

-- New modules on the starter profiles (provisionTenant() does the same for new organisations).
INSERT INTO "ProfileModulePermission" (id, "tenantId", "profileId", module, "canView", "canCreate", "canEdit", "canDelete", "canImport", "canExport", "viewScope", "editScope")
SELECT gen_random_uuid(), p."tenantId", p.id, g.module, g.v, g.c, g.e, g.d, g.io, g.io, g.vs::"RecordScope", g.es::"RecordScope"
FROM "Profile" p
JOIN (VALUES
  ('Administrator', 'VENDOR', true, true, true, true, true, 'ALL', 'ALL'),
  ('Administrator', 'PURCHASE_ORDER', true, true, true, true, true, 'ALL', 'ALL'),
  ('Administrator', 'INVENTORY', true, true, true, true, true, 'ALL', 'ALL'),
  ('Finance', 'VENDOR', true, true, true, true, true, 'ALL', 'ALL'),
  ('Finance', 'PURCHASE_ORDER', true, true, true, true, true, 'ALL', 'ALL'),
  ('Finance', 'INVENTORY', true, true, true, true, true, 'ALL', 'ALL'),
  ('Sales Manager', 'SUBSCRIPTION', true, false, false, false, false, 'SUBORDINATES', 'NONE'),
  ('Sales Manager', 'ASSET', true, false, false, false, false, 'ALL', 'NONE'),
  ('Sales Manager', 'INVENTORY', true, false, false, false, false, 'ALL', 'NONE'),
  ('Sales Manager', 'VENDOR', true, false, false, false, false, 'ALL', 'NONE'),
  ('Sales Executive', 'SUBSCRIPTION', true, false, false, false, false, 'OWN', 'NONE'),
  ('Sales Executive', 'ASSET', true, false, false, false, false, 'ALL', 'NONE'),
  ('Sales Executive', 'INVENTORY', true, false, false, false, false, 'ALL', 'NONE'),
  ('Read Only', 'VENDOR', true, false, false, false, false, 'ALL', 'NONE'),
  ('Read Only', 'PURCHASE_ORDER', true, false, false, false, false, 'ALL', 'NONE'),
  ('Read Only', 'INVENTORY', true, false, false, false, false, 'ALL', 'NONE')
) AS g(profile, module, v, c, e, d, io, vs, es) ON g.profile = p.name
ON CONFLICT ("profileId", module) DO NOTHING;

-- ─────────────────────────── Grants ───────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Vendor", "Warehouse", "StockLevel", "PurchaseOrder", "PurchaseOrderLine",
      "GoodsReceipt", "GoodsReceiptLine", "Delivery", "DeliveryLine", "Asset",
      "Subscription", "SubscriptionChange", "SubscriptionBillingRun" TO crm_app;
    GRANT SELECT, INSERT ON "StockMovement" TO crm_app;
  END IF;
END $$;
