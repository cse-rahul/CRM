-- Organisation branding: a logo per organisation. The product name stays fixed.

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "logoUpdatedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TenantLogo" (
    "tenantId" UUID NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantLogo_pkey" PRIMARY KEY ("tenantId")
);

-- AddForeignKey
ALTER TABLE "TenantLogo" ADD CONSTRAINT "TenantLogo_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each organisation sees only its own logo.
ALTER TABLE "TenantLogo" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantLogo" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "TenantLogo"
  USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

-- A logo is at most 512 KB.
ALTER TABLE "TenantLogo" ADD CONSTRAINT "TenantLogo_size_check" CHECK (octet_length("data") <= 524288);
ALTER TABLE "TenantLogo" ADD CONSTRAINT "TenantLogo_mime_check" CHECK ("mimeType" IN ('image/png', 'image/jpeg', 'image/webp'));
