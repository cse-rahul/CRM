-- Invited users who have not chosen a password yet, by email, across organisations: "Continue with Google /
-- Microsoft / Zoho" with that verified email accepts the invitation (see AccountService.linkAndSignIn).
CREATE OR REPLACE FUNCTION auth_invited_by_email(p_email text)
RETURNS TABLE ("tenantId" uuid, "userId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u."tenantId", u.id FROM "User" u
  JOIN "Tenant" t ON t.id = u."tenantId"
  WHERE u.email = lower(trim(p_email)) AND u.status = 'INVITED' AND t.status = 'ACTIVE'
  ORDER BY u."createdAt"
  LIMIT 20;
$$;
REVOKE ALL ON FUNCTION auth_invited_by_email(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT EXECUTE ON FUNCTION auth_invited_by_email(text) TO crm_app;
  END IF;
END $$;
