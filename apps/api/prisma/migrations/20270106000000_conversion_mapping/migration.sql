-- Conversion mapping: which source fields fill which custom fields of the record a conversion makes.
CREATE TABLE "ConversionMapping" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    CONSTRAINT "ConversionMapping_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ConversionMapping_tenantId_source_target_key" ON "ConversionMapping"("tenantId", "source", "target");
ALTER TABLE "ConversionMapping" ADD CONSTRAINT "ConversionMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ConversionMapping" ADD CONSTRAINT "ConversionMapping_fields_array" CHECK (jsonb_typeof("fields") = 'array');

-- Each organisation sees only its own.
ALTER TABLE "ConversionMapping" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConversionMapping" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ConversionMapping"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
