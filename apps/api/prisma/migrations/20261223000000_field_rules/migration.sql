-- Field rules: when a field matches, other fields become mandatory, shown or hidden.

-- CreateTable
CREATE TABLE "FieldRule" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "conditionField" TEXT NOT NULL,
    "operator" TEXT NOT NULL DEFAULT 'IN',
    "values" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requiredFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "showFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hideFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "askInPopup" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FieldRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FieldRule_tenantId_module_idx" ON "FieldRule"("tenantId", "module");

ALTER TABLE "FieldRule" ADD CONSTRAINT "FieldRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldRule" ADD CONSTRAINT "FieldRule_operator_check" CHECK ("operator" IN ('IN', 'NOT_IN', 'EMPTY', 'NOT_EMPTY'));

-- Each organisation sees only its own rules.
ALTER TABLE "FieldRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FieldRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "FieldRule"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
