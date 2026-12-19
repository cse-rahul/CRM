-- List columns, in order: the organisation's default per module, and each user's own choice.
CREATE TABLE "ListColumnsDefault" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "columns" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    CONSTRAINT "ListColumnsDefault_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "UserListColumns" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "columns" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserListColumns_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ListColumnsDefault_tenantId_module_key" ON "ListColumnsDefault"("tenantId", "module");
CREATE UNIQUE INDEX "UserListColumns_userId_module_key" ON "UserListColumns"("userId", "module");
ALTER TABLE "ListColumnsDefault" ADD CONSTRAINT "ListColumnsDefault_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserListColumns" ADD CONSTRAINT "UserListColumns_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ListColumnsDefault" ADD CONSTRAINT "ListColumnsDefault_columns_present" CHECK (cardinality("columns") > 0);
ALTER TABLE "UserListColumns" ADD CONSTRAINT "UserListColumns_columns_present" CHECK (cardinality("columns") > 0);

-- Each organisation sees only its own.
ALTER TABLE "ListColumnsDefault" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ListColumnsDefault" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ListColumnsDefault"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
ALTER TABLE "UserListColumns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserListColumns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "UserListColumns"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());
