-- One organisation per person: sign-up is refused when the email belongs to any user of any organisation (active,
-- invited or deactivated), or the mobile number to any organisation. Row-level security hides other organisations'
-- users, so the check runs as the owner and answers only which of the two is taken, never where.
-- Mobile numbers compare on their last 10 digits, so "+91 98200 00000", "098200 00000" and "9820000000" are one number.

CREATE OR REPLACE FUNCTION signup_contact_taken(p_email text, p_phone text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM "User" WHERE email = lower(trim(p_email))) THEN 'EMAIL'
    WHEN length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) >= 10 AND EXISTS (
      SELECT 1 FROM "Tenant"
      WHERE right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = right(regexp_replace(p_phone, '\D', '', 'g'), 10)
    ) THEN 'PHONE'
  END
$$;

REVOKE ALL ON FUNCTION signup_contact_taken(text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT EXECUTE ON FUNCTION signup_contact_taken(text, text) TO crm_app;
  END IF;
END $$;
