-- Calls, reminders, repeating activities and in-app notifications.


ALTER TABLE "Meeting" ADD COLUMN     "reminder" TEXT NOT NULL DEFAULT 'None',
ADD COLUMN     "reminderAt" TIMESTAMP(3),
ADD COLUMN     "reminderSentAt" TIMESTAMP(3),
ADD COLUMN     "repeat" TEXT NOT NULL DEFAULT 'Never',
ADD COLUMN     "repeatUntil" DATE,
ADD COLUMN     "repeatedAt" TIMESTAMP(3);

ALTER TABLE "Task" ADD COLUMN     "reminderAt" TIMESTAMP(3),
ADD COLUMN     "reminderSentAt" TIMESTAMP(3),
ADD COLUMN     "repeat" TEXT NOT NULL DEFAULT 'Never',
ADD COLUMN     "repeatUntil" DATE,
ADD COLUMN     "repeatedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Call" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "recordNo" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "callType" TEXT NOT NULL DEFAULT 'Outbound',
    "status" TEXT NOT NULL DEFAULT 'Scheduled',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER,
    "purpose" TEXT,
    "result" TEXT,
    "reminderAt" TIMESTAMP(3),
    "reminder" TEXT NOT NULL DEFAULT 'None',
    "reminderSentAt" TIMESTAMP(3),
    "repeat" TEXT NOT NULL DEFAULT 'Never',
    "repeatUntil" DATE,
    "repeatedAt" TIMESTAMP(3),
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

    CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "module" TEXT,
    "recordId" UUID,
    "readAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Call_tenantId_ownerId_idx" ON "Call"("tenantId", "ownerId");

CREATE INDEX "Call_tenantId_deletedAt_idx" ON "Call"("tenantId", "deletedAt");

CREATE INDEX "Call_tenantId_createdAt_idx" ON "Call"("tenantId", "createdAt");

CREATE INDEX "Call_leadId_idx" ON "Call"("leadId");

CREATE INDEX "Call_contactId_idx" ON "Call"("contactId");

CREATE INDEX "Call_accountId_idx" ON "Call"("accountId");

CREATE INDEX "Call_dealId_idx" ON "Call"("dealId");

CREATE INDEX "Call_quoteId_idx" ON "Call"("quoteId");

CREATE INDEX "Call_salesOrderId_idx" ON "Call"("salesOrderId");

CREATE INDEX "Call_invoiceId_idx" ON "Call"("invoiceId");

CREATE INDEX "Call_purchaseOrderId_idx" ON "Call"("purchaseOrderId");

CREATE INDEX "Call_vendorId_idx" ON "Call"("vendorId");

CREATE INDEX "Call_tenantId_startsAt_idx" ON "Call"("tenantId", "startsAt");

CREATE UNIQUE INDEX "Call_tenantId_recordNo_key" ON "Call"("tenantId", "recordNo");

CREATE INDEX "Notification_tenantId_userId_createdAt_idx" ON "Notification"("tenantId", "userId", "createdAt" DESC);

CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "Call" ADD CONSTRAINT "Call_duration" CHECK ("durationMinutes" IS NULL OR "durationMinutes" BETWEEN 0 AND 1440);

-- What the reminder worker looks for, kept small.
CREATE INDEX "Task_reminder_due_idx" ON "Task" ("reminderAt") WHERE "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL;
CREATE INDEX "Meeting_reminder_due_idx" ON "Meeting" ("reminderAt") WHERE "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL;
CREATE INDEX "Call_reminder_due_idx" ON "Call" ("reminderAt") WHERE "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL;
CREATE INDEX "Task_repeat_due_idx" ON "Task" ("dueDate") WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL;
CREATE INDEX "Meeting_repeat_due_idx" ON "Meeting" ("startsAt") WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL;
CREATE INDEX "Call_repeat_due_idx" ON "Call" ("startsAt") WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL;

-- ─────────────────────────── Row-level security ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Call', 'Notification']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())', t);
  END LOOP;
END $$;

-- ─────────────────────────── Audit, search, Record IDs ───────────────────────────

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON "Call" FOR EACH ROW EXECUTE FUNCTION audit_row('CALL', 'id');
CREATE TRIGGER search_index AFTER INSERT OR UPDATE OR DELETE ON "Call"
  FOR EACH ROW EXECUTE FUNCTION search_index_generic('CALL', 'subject', 'callType,status,result');
CREATE INDEX "Call_subject_trgm_idx" ON "Call" USING gin (subject gin_trgm_ops);
CREATE TRIGGER record_no BEFORE INSERT OR UPDATE ON "Call" FOR EACH ROW EXECUTE FUNCTION record_no('CALL', 'CL-');

-- ─────────────────────────── Work for the reminder worker ───────────────────────────
-- The worker runs outside any organisation, so row-level security would hide everything. This function (owned by
-- the migration role) lists only what is due, as ids; the worker then claims and handles each item inside that
-- organisation's own transaction, where RLS applies again.

CREATE OR REPLACE FUNCTION due_activity_work(p_limit int) RETURNS TABLE (kind text, module text, tenant_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  (SELECT 'REMINDER', 'TASK', "tenantId", t.id FROM "Task" t
    WHERE "reminderAt" <= now() AND "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL AND status <> 'Completed'
    ORDER BY "reminderAt" LIMIT p_limit)
  UNION ALL
  (SELECT 'REMINDER', 'MEETING', "tenantId", m.id FROM "Meeting" m
    WHERE "reminderAt" <= now() AND "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL AND status = 'Planned'
    ORDER BY "reminderAt" LIMIT p_limit)
  UNION ALL
  (SELECT 'REMINDER', 'CALL', "tenantId", c.id FROM "Call" c
    WHERE "reminderAt" <= now() AND "reminderSentAt" IS NULL AND "reminderAt" IS NOT NULL AND "deletedAt" IS NULL AND status = 'Scheduled'
    ORDER BY "reminderAt" LIMIT p_limit)
  UNION ALL
  (SELECT 'REPEAT', 'TASK', "tenantId", t.id FROM "Task" t
    WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL AND "dueDate" < (now() AT TIME ZONE 'Asia/Kolkata')::date
    ORDER BY "dueDate" LIMIT p_limit)
  UNION ALL
  (SELECT 'REPEAT', 'MEETING', "tenantId", m.id FROM "Meeting" m
    WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL AND "startsAt" <= now()
    ORDER BY "startsAt" LIMIT p_limit)
  UNION ALL
  (SELECT 'REPEAT', 'CALL', "tenantId", c.id FROM "Call" c
    WHERE "repeat" <> 'Never' AND "repeatedAt" IS NULL AND "deletedAt" IS NULL AND "startsAt" <= now()
    ORDER BY "startsAt" LIMIT p_limit)
$$;
REVOKE ALL ON FUNCTION due_activity_work(int) FROM PUBLIC;

-- Notifications still to email. They are mailed after the transaction that made them commits, so a write that
-- rolls back sends nothing.
CREATE INDEX "Notification_unmailed_idx" ON "Notification"("createdAt") WHERE "emailedAt" IS NULL;

CREATE OR REPLACE FUNCTION due_notification_mail(p_limit int) RETURNS TABLE (tenant_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT "tenantId", n.id FROM "Notification" n WHERE "emailedAt" IS NULL ORDER BY "createdAt" LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION due_notification_mail(int) FROM PUBLIC;

-- ─────────────────────────── Grants and permissions ───────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Call", "Notification" TO crm_app;
    GRANT EXECUTE ON FUNCTION due_activity_work(int) TO crm_app;
    GRANT EXECUTE ON FUNCTION due_notification_mail(int) TO crm_app;
  END IF;
END $$;

INSERT INTO "ProfileModulePermission" (id, "tenantId", "profileId", module, "canView", "canCreate", "canEdit", "canDelete", "canImport", "canExport", "viewScope", "editScope")
SELECT gen_random_uuid(), p."tenantId", p.id, 'CALL', true, true, true, true, false, false, 'OWN', 'OWN'
FROM "Profile" p WHERE p.name = 'Finance'
ON CONFLICT ("profileId", module) DO NOTHING;

-- The reminder and repeat bookkeeping the scheduler writes is not a change anyone made: keep it off the timeline.
CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  masked  constant text[] := ARRAY['passwordHash', 'totpSecretEnc', 'keyHash', 'refreshTokenHash', 'previousHash'];
  ignored constant text[] := ARRAY['updatedAt', 'version', 'lastLoginAt', 'lastUsedAt', 'failedLoginCount', 'nextSeq', 'reminderSentAt', 'repeatedAt'];
  id_col  text := coalesce(TG_ARGV[1], 'id');
  old_j   jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_j   jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  row_j   jsonb := coalesce(new_j, old_j);
  diff    jsonb;
  act     text := CASE TG_OP WHEN 'INSERT' THEN 'CREATE' ELSE TG_OP END;
BEGIN
  SELECT jsonb_object_agg(
           k,
           CASE WHEN k = ANY (masked)
             THEN jsonb_build_object('old', CASE WHEN old_j ? k AND old_j->k <> 'null' THEN '"***"'::jsonb END,
                                     'new', CASE WHEN new_j ? k AND new_j->k <> 'null' THEN '"***"'::jsonb END)
             ELSE jsonb_build_object('old', old_j->k, 'new', new_j->k)
           END)
    INTO diff
  FROM jsonb_object_keys(row_j) AS k
  WHERE k <> ALL (ignored)
    AND k NOT IN ('tenantId', 'createdAt')
    AND (old_j->k) IS DISTINCT FROM (new_j->k)
    AND NOT (TG_OP = 'INSERT' AND new_j->k = 'null');

  IF diff IS NULL THEN
    RETURN NULL; -- only ignored columns changed
  END IF;

  IF TG_OP = 'UPDATE' AND diff ? 'deletedAt' THEN
    act := CASE WHEN new_j->'deletedAt' = 'null' THEN 'RESTORE' ELSE 'DELETE' END;
  END IF;

  INSERT INTO "AuditEvent" ("tenantId", module, "recordId", action, "actorType", "actorId", "requestId", ip, changes)
  VALUES (
    (row_j->>'tenantId')::uuid,
    TG_ARGV[0],
    (row_j->>id_col)::uuid,
    act,
    coalesce(app_setting('actor_type'), 'SYSTEM')::"ActorType",
    app_setting('user_id')::uuid,
    app_setting('request_id'),
    app_setting('ip'),
    diff);
  RETURN NULL;
END $$;
