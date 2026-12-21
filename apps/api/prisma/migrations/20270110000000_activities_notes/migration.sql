-- Tasks, meetings (with participants) and notes. Tasks and meetings are record modules like the others:
-- tenant isolation, audit, search, Record IDs (TK-, MT-). Notes hang off any record and follow its access.

-- CreateTable
CREATE TABLE "Task" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "recordNo" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "dueDate" DATE,
    "status" TEXT NOT NULL DEFAULT 'Not Started',
    "priority" TEXT NOT NULL DEFAULT 'Normal',
    "completedAt" TIMESTAMP(3),
    "leadId" UUID,
    "contactId" UUID,
    "accountId" UUID,
    "dealId" UUID,
    "quoteId" UUID,
    "salesOrderId" UUID,
    "invoiceId" UUID,
    "purchaseOrderId" UUID,
    "vendorId" UUID,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Meeting" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "recordNo" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "location" TEXT,
    "allDay" BOOLEAN NOT NULL DEFAULT false,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Planned',
    "leadId" UUID,
    "contactId" UUID,
    "accountId" UUID,
    "dealId" UUID,
    "quoteId" UUID,
    "salesOrderId" UUID,
    "invoiceId" UUID,
    "purchaseOrderId" UUID,
    "vendorId" UUID,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Meeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingParticipant" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "meetingId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Note" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "recordId" UUID NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "updatedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Task_tenantId_ownerId_idx" ON "Task"("tenantId", "ownerId");

CREATE INDEX "Task_tenantId_deletedAt_idx" ON "Task"("tenantId", "deletedAt");

CREATE INDEX "Task_tenantId_createdAt_idx" ON "Task"("tenantId", "createdAt");

CREATE INDEX "Task_leadId_idx" ON "Task"("leadId");

CREATE INDEX "Task_contactId_idx" ON "Task"("contactId");

CREATE INDEX "Task_accountId_idx" ON "Task"("accountId");

CREATE INDEX "Task_dealId_idx" ON "Task"("dealId");

CREATE INDEX "Task_quoteId_idx" ON "Task"("quoteId");

CREATE INDEX "Task_salesOrderId_idx" ON "Task"("salesOrderId");

CREATE INDEX "Task_invoiceId_idx" ON "Task"("invoiceId");

CREATE INDEX "Task_purchaseOrderId_idx" ON "Task"("purchaseOrderId");

CREATE INDEX "Task_vendorId_idx" ON "Task"("vendorId");

CREATE INDEX "Task_tenantId_dueDate_idx" ON "Task"("tenantId", "dueDate");

CREATE UNIQUE INDEX "Task_tenantId_recordNo_key" ON "Task"("tenantId", "recordNo");

CREATE INDEX "Meeting_tenantId_ownerId_idx" ON "Meeting"("tenantId", "ownerId");

CREATE INDEX "Meeting_tenantId_deletedAt_idx" ON "Meeting"("tenantId", "deletedAt");

CREATE INDEX "Meeting_tenantId_createdAt_idx" ON "Meeting"("tenantId", "createdAt");

CREATE INDEX "Meeting_leadId_idx" ON "Meeting"("leadId");

CREATE INDEX "Meeting_contactId_idx" ON "Meeting"("contactId");

CREATE INDEX "Meeting_accountId_idx" ON "Meeting"("accountId");

CREATE INDEX "Meeting_dealId_idx" ON "Meeting"("dealId");

CREATE INDEX "Meeting_quoteId_idx" ON "Meeting"("quoteId");

CREATE INDEX "Meeting_salesOrderId_idx" ON "Meeting"("salesOrderId");

CREATE INDEX "Meeting_invoiceId_idx" ON "Meeting"("invoiceId");

CREATE INDEX "Meeting_purchaseOrderId_idx" ON "Meeting"("purchaseOrderId");

CREATE INDEX "Meeting_vendorId_idx" ON "Meeting"("vendorId");

CREATE INDEX "Meeting_tenantId_startsAt_idx" ON "Meeting"("tenantId", "startsAt");

CREATE UNIQUE INDEX "Meeting_tenantId_recordNo_key" ON "Meeting"("tenantId", "recordNo");

CREATE INDEX "MeetingParticipant_tenantId_kind_refId_idx" ON "MeetingParticipant"("tenantId", "kind", "refId");

CREATE UNIQUE INDEX "MeetingParticipant_meetingId_kind_refId_key" ON "MeetingParticipant"("meetingId", "kind", "refId");

CREATE INDEX "Note_tenantId_module_recordId_createdAt_idx" ON "Note"("tenantId", "module", "recordId", "createdAt" DESC);


-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingParticipant" ADD CONSTRAINT "MeetingParticipant_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A meeting ends when or after it starts.
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_ends_after_start" CHECK ("endsAt" >= "startsAt");
ALTER TABLE "MeetingParticipant" ADD CONSTRAINT "MeetingParticipant_kind" CHECK (kind IN ('USER', 'CONTACT', 'LEAD'));
ALTER TABLE "Note" ADD CONSTRAINT "Note_body_length" CHECK (length(body) BETWEEN 1 AND 20000);

-- ─────────────────────────── Row-level security ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Task', 'Meeting', 'MeetingParticipant', 'Note']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())', t);
  END LOOP;
END $$;

-- ─────────────────────────── Audit, search, Record IDs ───────────────────────────
-- Participants show on their meeting's timeline. Notes write their own events on the record they are on.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "Task" FOR EACH ROW EXECUTE FUNCTION audit_row('TASK', 'id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "Meeting" FOR EACH ROW EXECUTE FUNCTION audit_row('MEETING', 'id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "MeetingParticipant" FOR EACH ROW EXECUTE FUNCTION audit_row('MEETING', 'meetingId');

CREATE TRIGGER search_index AFTER INSERT OR UPDATE OR DELETE ON "Task"
  FOR EACH ROW EXECUTE FUNCTION search_index_generic('TASK', 'subject', 'status,priority,dueDate');
CREATE TRIGGER search_index AFTER INSERT OR UPDATE OR DELETE ON "Meeting"
  FOR EACH ROW EXECUTE FUNCTION search_index_generic('MEETING', 'title', 'location,status');

CREATE INDEX "Task_subject_trgm_idx" ON "Task" USING gin (subject gin_trgm_ops);
CREATE INDEX "Meeting_title_trgm_idx" ON "Meeting" USING gin (title gin_trgm_ops);

CREATE TRIGGER record_no BEFORE INSERT OR UPDATE ON "Task" FOR EACH ROW EXECUTE FUNCTION record_no('TASK', 'TK-');
CREATE TRIGGER record_no BEFORE INSERT OR UPDATE ON "Meeting" FOR EACH ROW EXECUTE FUNCTION record_no('MEETING', 'MT-');

-- ─────────────────────────── Grants ───────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Task", "Meeting", "MeetingParticipant", "Note" TO crm_app;
  END IF;
END $$;

-- Finance follows up too (payments, renewals): its own tasks, meetings and notes. provisionTenant() does the same.
INSERT INTO "ProfileModulePermission" (id, "tenantId", "profileId", module, "canView", "canCreate", "canEdit", "canDelete", "canImport", "canExport", "viewScope", "editScope")
SELECT gen_random_uuid(), p."tenantId", p.id, m.module, true, true, true, true, false, false, 'OWN', 'OWN'
FROM "Profile" p CROSS JOIN (VALUES ('TASK'), ('MEETING'), ('NOTE')) AS m(module)
WHERE p.name = 'Finance'
ON CONFLICT ("profileId", module) DO NOTHING;
