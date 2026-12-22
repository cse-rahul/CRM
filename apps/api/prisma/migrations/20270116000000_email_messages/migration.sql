-- Emails sent from records: a quote or an invoice to the customer, with its PDF.

CREATE TABLE "EmailMessage" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "recordId" UUID NOT NULL,
    "toAddresses" TEXT[],
    "ccAddresses" TEXT[],
    "replyTo" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "quoteRevision" INTEGER,
    "status" TEXT NOT NULL,
    "sentBy" UUID,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EmailMessage_tenantId_module_recordId_sentAt_idx" ON "EmailMessage"("tenantId", "module", "recordId", "sentAt");
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_status_check" CHECK ("status" IN ('SENT', 'LOGGED'));
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_recipients_check"
  CHECK (cardinality("toAddresses") BETWEEN 1 AND 20 AND cardinality(coalesce("ccAddresses", '{}')) <= 20);

ALTER TABLE "EmailMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EmailMessage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "EmailMessage" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT ON "EmailMessage" TO crm_app;
    REVOKE UPDATE, DELETE ON "EmailMessage" FROM crm_app;
  END IF;
END $$;
