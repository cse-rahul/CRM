-- The Nimit360 superadmin portal (a separate app) works on organisations through these functions only. Its database
-- login is a member of crm_platform, which may execute them and nothing else of the CRM: it never reads records,
-- and row-level security still guards every organisation's data from the CRM's own role.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_platform') THEN
    CREATE ROLE crm_platform NOLOGIN;
  END IF;
END $$;

-- Every organisation with its plan, dates, licences and user counts.
CREATE OR REPLACE FUNCTION platform_tenants()
RETURNS TABLE (
  id uuid, slug text, name text, plan text, status text, seats int,
  trial_ends_at timestamp, subscription_starts_at timestamp, subscription_ends_at timestamp,
  industry text, team_size text, country text, phone text, created_at timestamp,
  users_active bigint, users_invited bigint, users_disabled bigint, last_login_at timestamp,
  owner_name text, owner_email text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.slug, t.name, t.plan, t.status, t.seats,
    t."trialEndsAt", t."subscriptionStartsAt", t."subscriptionEndsAt",
    t.industry, t."teamSize", t.country, t.phone, t."createdAt",
    count(u.id) FILTER (WHERE u.status = 'ACTIVE'),
    count(u.id) FILTER (WHERE u.status = 'INVITED'),
    count(u.id) FILTER (WHERE u.status NOT IN ('ACTIVE', 'INVITED')),
    max(u."lastLoginAt"),
    o.name, o.email
  FROM "Tenant" t
  LEFT JOIN "User" u ON u."tenantId" = t.id
  LEFT JOIN LATERAL (SELECT f.name, f.email FROM "User" f WHERE f."tenantId" = t.id ORDER BY f."createdAt" LIMIT 1) o ON true
  GROUP BY t.id, o.name, o.email
  ORDER BY t."createdAt" DESC
$$;

-- An organisation's users, for support: who they are, their role and profile, and when they last signed in.
CREATE OR REPLACE FUNCTION platform_tenant_users(p_tenant uuid)
RETURNS TABLE (id uuid, name text, email text, status text, role_name text, profile_name text, last_login_at timestamp, created_at timestamp)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.name, u.email, u.status::text, r.name, p.name, u."lastLoginAt", u."createdAt"
  FROM "User" u JOIN "Role" r ON r.id = u."roleId" JOIN "Profile" p ON p.id = u."profileId"
  WHERE u."tenantId" = p_tenant
  ORDER BY u."createdAt"
$$;

-- Plan, trial, subscription, licences and status of one organisation, all at once (the portal sends the whole set).
-- Licences cannot go below the users holding one (active and invited).
CREATE OR REPLACE FUNCTION platform_update_tenant(
  p_tenant uuid, p_plan text, p_status text, p_seats int,
  p_trial_ends_at timestamp, p_subscription_starts_at timestamp, p_subscription_ends_at timestamp
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  used bigint;
BEGIN
  IF p_plan NOT IN ('TRIAL', 'STARTER', 'GROWTH', 'ENTERPRISE') THEN
    RAISE EXCEPTION 'Unknown plan %', p_plan USING ERRCODE = '22023';
  END IF;
  IF p_status NOT IN ('ACTIVE', 'SUSPENDED') THEN
    RAISE EXCEPTION 'Unknown status %', p_status USING ERRCODE = '22023';
  END IF;
  IF p_seats IS NULL OR p_seats < 1 OR p_seats > 100000 THEN
    RAISE EXCEPTION 'Licences must be between 1 and 100000' USING ERRCODE = '22023';
  END IF;
  IF p_subscription_starts_at IS NOT NULL AND p_subscription_ends_at IS NOT NULL AND p_subscription_ends_at <= p_subscription_starts_at THEN
    RAISE EXCEPTION 'The subscription must end after it starts' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO used FROM "User" WHERE "tenantId" = p_tenant AND status IN ('ACTIVE', 'INVITED');
  IF p_seats < used THEN
    RAISE EXCEPTION '% users hold a licence: licences cannot be fewer', used USING ERRCODE = '22023';
  END IF;
  UPDATE "Tenant" SET plan = p_plan, status = p_status, seats = p_seats, "trialEndsAt" = p_trial_ends_at,
    "subscriptionStartsAt" = p_subscription_starts_at, "subscriptionEndsAt" = p_subscription_ends_at
  WHERE id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such organisation' USING ERRCODE = 'P0002';
  END IF;
END $$;

REVOKE ALL ON FUNCTION platform_tenants() FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_tenant_users(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_update_tenant(uuid, text, text, int, timestamp, timestamp, timestamp) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO crm_platform;
GRANT EXECUTE ON FUNCTION platform_tenants() TO crm_platform;
GRANT EXECUTE ON FUNCTION platform_tenant_users(uuid) TO crm_platform;
GRANT EXECUTE ON FUNCTION platform_update_tenant(uuid, text, text, int, timestamp, timestamp, timestamp) TO crm_platform;
