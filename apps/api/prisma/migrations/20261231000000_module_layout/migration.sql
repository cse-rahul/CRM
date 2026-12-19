-- Layout of a module per organisation: sections, field order, renamed fields, unique standard fields.
CREATE TABLE "ModuleLayout" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "sections" JSONB NOT NULL DEFAULT '[]',
    "labels" JSONB NOT NULL DEFAULT '{}',
    "uniqueFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    CONSTRAINT "ModuleLayout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ModuleLayout_tenantId_module_key" ON "ModuleLayout"("tenantId", "module");
ALTER TABLE "ModuleLayout" ADD CONSTRAINT "ModuleLayout_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModuleLayout" ADD CONSTRAINT "ModuleLayout_sections_array" CHECK (jsonb_typeof("sections") = 'array');
ALTER TABLE "ModuleLayout" ADD CONSTRAINT "ModuleLayout_labels_object" CHECK (jsonb_typeof("labels") = 'object');

-- Each organisation sees only its own layouts.
ALTER TABLE "ModuleLayout" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ModuleLayout" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ModuleLayout"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
