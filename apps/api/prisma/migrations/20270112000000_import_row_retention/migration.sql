-- Import rows hold the file as it was uploaded (names, phones, emails). They are kept while the result sheets and
-- Undo are useful, then removed; the job itself stays as history with its counts.

ALTER TABLE "ImportJob" ADD COLUMN "rowsPurgedAt" TIMESTAMP(3);

-- Jobs whose rows are due to go, across organisations (the scheduler then works on each in that organisation's own
-- transaction, where RLS applies): finished ones p_finished_days after they ended, and ones never run (or stopped
-- running with no heartbeat) p_abandoned_days after they were last touched.
CREATE OR REPLACE FUNCTION due_import_purge(p_finished_days int, p_abandoned_days int, p_limit int) RETURNS TABLE (tenant_id uuid, id uuid, abandoned boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT j."tenantId", j.id, j.status IN ('MAPPING', 'VALIDATED', 'RUNNING')
  FROM "ImportJob" j
  WHERE j."rowsPurgedAt" IS NULL AND (
    (j.status IN ('DONE', 'CANCELLED', 'FAILED', 'UNDONE')
      AND COALESCE(j."undoneAt", j."finishedAt", j."updatedAt") < now() - make_interval(days => p_finished_days))
    OR (j.status IN ('MAPPING', 'VALIDATED') AND j."updatedAt" < now() - make_interval(days => p_abandoned_days))
    OR (j.status = 'RUNNING' AND COALESCE(j."heartbeatAt", j."updatedAt") < now() - make_interval(days => p_abandoned_days))
  )
  ORDER BY j."createdAt"
  LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION due_import_purge(int, int, int) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT EXECUTE ON FUNCTION due_import_purge(int, int, int) TO crm_app;
  END IF;
END $$;
