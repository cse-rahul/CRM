-- Phase 2–4 record modules: leads, contacts, pipelines and deals, products, quotes, sales orders, invoices.
-- Tables come from the Prisma schema diff; the rules (RLS, audit, search, invoice lock) follow below.

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "accountType" TEXT,
ADD COLUMN     "annualRevenue" DECIMAL(16,2),
ADD COLUMN     "customerKind" TEXT NOT NULL DEFAULT 'REGULAR',
ADD COLUMN     "description" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "employees" INTEGER;

-- CreateTable
CREATE TABLE "Lead" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "salutation" TEXT,
    "firstName" TEXT,
    "lastName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT,
    "title" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "mobile" TEXT,
    "website" TEXT,
    "leadSource" TEXT,
    "leadStatus" TEXT NOT NULL DEFAULT 'New',
    "industry" TEXT,
    "annualRevenue" DECIMAL(16,2),
    "employees" INTEGER,
    "rating" TEXT,
    "gstin" TEXT,
    "address" JSONB,
    "description" TEXT,
    "convertedAt" TIMESTAMP(3),
    "convertedAccountId" UUID,
    "convertedContactId" UUID,
    "convertedDealId" UUID,
    "ownerId" UUID NOT NULL,
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "salutation" TEXT,
    "firstName" TEXT,
    "lastName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" UUID,
    "title" TEXT,
    "department" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "mobile" TEXT,
    "dateOfBirth" DATE,
    "leadSource" TEXT,
    "mailingAddress" JSONB,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pipeline" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipelineStage" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "pipelineId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'OPEN',
    "probability" INTEGER NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "requiredFields" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "PipelineStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deal" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" UUID,
    "contactId" UUID,
    "pipelineId" UUID NOT NULL,
    "stageId" UUID NOT NULL,
    "amount" DECIMAL(16,2),
    "closingDate" DATE,
    "probability" INTEGER,
    "dealType" TEXT,
    "leadSource" TEXT,
    "nextStep" TEXT,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "productType" TEXT NOT NULL DEFAULT 'SERVICE',
    "hsnSac" TEXT,
    "unit" TEXT,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "taxRate" DECIMAL(5,2) NOT NULL DEFAULT 18,
    "vendorName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quote" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "entityId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "contactId" UUID,
    "dealId" UUID,
    "quoteDate" DATE NOT NULL,
    "validUntil" DATE,
    "customerGstin" TEXT,
    "billingAddress" JSONB,
    "shippingAddress" JSONB,
    "billingStateCode" TEXT,
    "shippingStateCode" TEXT,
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
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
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

    CONSTRAINT "QuoteLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesOrder" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "entityId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "contactId" UUID,
    "dealId" UUID,
    "quoteId" UUID,
    "orderDate" DATE NOT NULL,
    "expectedDelivery" DATE,
    "customerPoNumber" TEXT,
    "customerGstin" TEXT,
    "billingAddress" JSONB,
    "shippingAddress" JSONB,
    "billingStateCode" TEXT,
    "shippingStateCode" TEXT,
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
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesOrderLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "salesOrderId" UUID NOT NULL,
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

    CONSTRAINT "SalesOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "entityId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "contactId" UUID,
    "quoteId" UUID,
    "salesOrderId" UUID,
    "invoiceDate" DATE NOT NULL,
    "dueDate" DATE,
    "issuedAt" TIMESTAMP(3),
    "amountPaid" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "customerGstin" TEXT,
    "billingAddress" JSONB,
    "shippingAddress" JSONB,
    "billingStateCode" TEXT,
    "shippingStateCode" TEXT,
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
    "territoryId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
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

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Lead_tenantId_ownerId_idx" ON "Lead"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Lead_tenantId_deletedAt_idx" ON "Lead"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Lead_tenantId_createdAt_idx" ON "Lead"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Contact_tenantId_ownerId_idx" ON "Contact"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Contact_tenantId_deletedAt_idx" ON "Contact"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Contact_tenantId_createdAt_idx" ON "Contact"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Contact_accountId_idx" ON "Contact"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Pipeline_tenantId_name_key" ON "Pipeline"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "PipelineStage_pipelineId_name_key" ON "PipelineStage"("pipelineId", "name");

-- CreateIndex
CREATE INDEX "Deal_tenantId_ownerId_idx" ON "Deal"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Deal_tenantId_deletedAt_idx" ON "Deal"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Deal_tenantId_createdAt_idx" ON "Deal"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Deal_accountId_idx" ON "Deal"("accountId");

-- CreateIndex
CREATE INDEX "Deal_stageId_idx" ON "Deal"("stageId");

-- CreateIndex
CREATE INDEX "Product_tenantId_ownerId_idx" ON "Product"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Product_tenantId_deletedAt_idx" ON "Product"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Product_tenantId_createdAt_idx" ON "Product"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Quote_tenantId_ownerId_idx" ON "Quote"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Quote_tenantId_deletedAt_idx" ON "Quote"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Quote_tenantId_createdAt_idx" ON "Quote"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Quote_accountId_idx" ON "Quote"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Quote_entityId_number_key" ON "Quote"("entityId", "number");

-- CreateIndex
CREATE INDEX "QuoteLine_quoteId_idx" ON "QuoteLine"("quoteId");

-- CreateIndex
CREATE INDEX "SalesOrder_tenantId_ownerId_idx" ON "SalesOrder"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "SalesOrder_tenantId_deletedAt_idx" ON "SalesOrder"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "SalesOrder_tenantId_createdAt_idx" ON "SalesOrder"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "SalesOrder_accountId_idx" ON "SalesOrder"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesOrder_entityId_number_key" ON "SalesOrder"("entityId", "number");

-- CreateIndex
CREATE INDEX "SalesOrderLine_salesOrderId_idx" ON "SalesOrderLine"("salesOrderId");

-- CreateIndex
CREATE INDEX "Invoice_tenantId_ownerId_idx" ON "Invoice"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "Invoice_tenantId_deletedAt_idx" ON "Invoice"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Invoice_tenantId_createdAt_idx" ON "Invoice"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Invoice_accountId_idx" ON "Invoice"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_entityId_number_key" ON "Invoice"("entityId", "number");

-- CreateIndex
CREATE INDEX "InvoiceLine_invoiceId_idx" ON "InvoiceLine"("invoiceId");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipelineStage" ADD CONSTRAINT "PipelineStage_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "Pipeline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "Pipeline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "PipelineStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteLine" ADD CONSTRAINT "QuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteLine" ADD CONSTRAINT "QuoteLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "IssuingEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─────────────────────────── Row-level security ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Lead', 'Contact', 'Pipeline', 'PipelineStage', 'Deal', 'Product',
                           'Quote', 'QuoteLine', 'SalesOrder', 'SalesOrderLine', 'Invoice', 'InvoiceLine']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())', t);
  END LOOP;
END $$;

-- ─────────────────────────── Audit ───────────────────────────
-- Line changes are recorded on their document's timeline.

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('Lead', 'LEAD', 'id'),
      ('Contact', 'CONTACT', 'id'),
      ('Pipeline', 'PIPELINE', 'id'),
      ('PipelineStage', 'PIPELINE', 'pipelineId'),
      ('Deal', 'DEAL', 'id'),
      ('Product', 'PRODUCT', 'id'),
      ('Quote', 'QUOTE', 'id'),
      ('QuoteLine', 'QUOTE', 'quoteId'),
      ('SalesOrder', 'SALES_ORDER', 'id'),
      ('SalesOrderLine', 'SALES_ORDER', 'salesOrderId'),
      ('Invoice', 'INVOICE', 'id'),
      ('InvoiceLine', 'INVOICE', 'invoiceId')
    ) AS v(tbl, module, id_col)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%L, %L)',
      t.tbl, t.module, t.id_col);
  END LOOP;
END $$;

-- ─────────────────────────── Search index ───────────────────────────
-- One trigger function for every module: TG_ARGV = module, title columns, field columns (comma-separated).
-- The title joins the non-empty title columns with ' · ' (e.g. 'QTMH/2627/00001 · AMC renewal').

CREATE OR REPLACE FUNCTION search_index_generic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r      jsonb;
  title  text;
  fields jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "SearchDocument" WHERE module = TG_ARGV[0] AND "recordId" = OLD.id;
    RETURN NULL;
  END IF;
  r := to_jsonb(NEW);
  IF r->>'deletedAt' IS NOT NULL THEN
    DELETE FROM "SearchDocument" WHERE module = TG_ARGV[0] AND "recordId" = NEW.id;
    RETURN NULL;
  END IF;
  SELECT string_agg(r->>c, ' · ' ORDER BY n) INTO title
  FROM unnest(string_to_array(TG_ARGV[1], ',')) WITH ORDINALITY AS u(c, n)
  WHERE coalesce(r->>c, '') <> '';
  SELECT coalesce(jsonb_object_agg(c, r->>c), '{}'::jsonb) INTO fields
  FROM unnest(string_to_array(TG_ARGV[2], ',')) AS c
  WHERE coalesce(r->>c, '') <> '';
  PERFORM search_upsert((r->>'tenantId')::uuid, TG_ARGV[0], NEW.id, coalesce(title, ''),
                        fields || search_custom_fields(r->'customFields'),
                        (r->>'ownerId')::uuid, (r->>'territoryId')::uuid);
  RETURN NULL;
END $$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('Lead', 'LEAD', 'name', 'company,email,phone,mobile,gstin,leadSource,leadStatus'),
      ('Contact', 'CONTACT', 'name', 'email,phone,mobile,title,department'),
      ('Deal', 'DEAL', 'name', 'dealType,leadSource,nextStep'),
      ('Product', 'PRODUCT', 'name', 'code,hsnSac,vendorName'),
      ('Quote', 'QUOTE', 'number,subject', 'customerGstin,status'),
      ('SalesOrder', 'SALES_ORDER', 'number,subject', 'customerGstin,status,customerPoNumber'),
      ('Invoice', 'INVOICE', 'number,subject', 'customerGstin,status')
    ) AS v(tbl, module, title_cols, field_cols)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER search_index AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION search_index_generic(%L, %L, %L)',
      t.tbl, t.module, t.title_cols, t.field_cols);
  END LOOP;
END $$;

-- Name lookups (list filter "contains", lookup pickers) and custom field filters.
CREATE INDEX "Lead_name_trgm_idx" ON "Lead" USING gin (name gin_trgm_ops);
CREATE INDEX "Contact_name_trgm_idx" ON "Contact" USING gin (name gin_trgm_ops);
CREATE INDEX "Deal_name_trgm_idx" ON "Deal" USING gin (name gin_trgm_ops);
CREATE INDEX "Product_name_trgm_idx" ON "Product" USING gin (name gin_trgm_ops);
CREATE INDEX "Lead_customFields_gin_idx" ON "Lead" USING gin ("customFields" jsonb_path_ops);
CREATE INDEX "Contact_customFields_gin_idx" ON "Contact" USING gin ("customFields" jsonb_path_ops);
CREATE INDEX "Deal_customFields_gin_idx" ON "Deal" USING gin ("customFields" jsonb_path_ops);

-- ─────────────────────────── Issued invoices are fixed ───────────────────────────
-- The app refuses these changes first; the triggers make sure no code path can.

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
    OR NEW."billingAddress" IS DISTINCT FROM OLD."billingAddress" OR NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt")
  THEN
    RAISE EXCEPTION 'Issued invoice % cannot change its tax, amount or party fields', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER invoice_lock BEFORE UPDATE OR DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION invoice_lock();

CREATE OR REPLACE FUNCTION invoice_line_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Invoice" i WHERE i.id = coalesce(NEW."invoiceId", OLD."invoiceId") AND i.status <> 'Draft') THEN
    RAISE EXCEPTION 'Lines of an issued invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;

CREATE TRIGGER invoice_line_lock BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceLine"
  FOR EACH ROW EXECUTE FUNCTION invoice_line_lock();

-- ─────────────────────────── Default pipeline for existing organisations ───────────────────────────
-- New organisations get theirs from provisionTenant().

INSERT INTO "Pipeline" (id, "tenantId", name, "isDefault", "sortOrder", "updatedAt")
SELECT gen_random_uuid(), t.id, 'Sales pipeline', true, 0, now() FROM "Tenant" t;

INSERT INTO "PipelineStage" (id, "tenantId", "pipelineId", name, kind, probability, "sortOrder")
SELECT gen_random_uuid(), p."tenantId", p.id, s.name, s.kind, s.probability, s.ord
FROM "Pipeline" p
CROSS JOIN (VALUES
  ('Qualification', 'OPEN', 10, 1),
  ('Needs analysis', 'OPEN', 20, 2),
  ('Proposal / price quote', 'OPEN', 50, 3),
  ('Negotiation / review', 'OPEN', 75, 4),
  ('Closed won', 'WON', 100, 5),
  ('Closed lost', 'LOST', 0, 6)
) AS s(name, kind, probability, ord);

-- ─────────────────────────── Grants ───────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Lead", "Contact", "Pipeline", "PipelineStage", "Deal", "Product",
      "Quote", "QuoteLine", "SalesOrder", "SalesOrderLine", "Invoice", "InvoiceLine" TO crm_app;
  END IF;
END $$;
