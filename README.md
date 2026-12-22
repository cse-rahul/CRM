# CRM

System of record for quotes, licence sales and GST invoicing across multiple GSTINs.
NestJS + React modular monolith on PostgreSQL, built in 6 phases from the CRM design pack.

## Layout

| Path | What |
| --- | --- |
| `packages/money` | Decimal helpers, rounding, INR formatting and amounts in words (lakh/crore) |
| `packages/gst` | GSTIN checksum, state codes, tax determination, line tax, HSN/SAC, financial year, document number formats |
| `packages/prorata` | Pure pro-rata engine (ADD, REDUCE, PLAN_CHANGE, CO_TERM; three day-count bases; reduction policies) |
| `apps/api` | NestJS API: auth, permissions, audit, numbering, issuing entities, Accounts (Phase 1, in progress). See [apps/api/README.md](apps/api/README.md) |
| `apps/web` | React 18 + Vite + Tailwind web app: login (with 2FA), Accounts, global search, custom field settings. See [apps/web/README.md](apps/web/README.md) |
| `infra/` | Docker Compose for local services (Postgres, Redis, SeaweedFS S3, Mailpit); Terraform for AWS in Phase 6 |

The three packages have no database, clock or framework code and are tested to 100% coverage.

## Getting started

```sh
corepack enable        # or: npm i -g pnpm@9
pnpm install
pnpm build
pnpm test
```

Local services (Postgres, Redis, S3 via SeaweedFS, Mailpit): `docker compose -f infra/docker-compose.yml up -d`, then copy `.env.example` to `.env` and fill in the secrets. API tests need these services running.

## Notes for Windows machines with Application Control

Native Node addons (`.node` files) may be blocked. The root `package.json` overrides Rollup with its WebAssembly build,
and Prisma runs with `engineType = "binary"` so it uses the engine executable instead of the `.node` library.
Turborepo's binary is blocked on such machines too, so the workspace uses `pnpm -r` (runs packages in dependency order).

## Sign up and sign in with Google, Microsoft or Zoho

The sign-up and login pages show a provider's button once its keys are in `.env` (restart the API after adding them).
A new visitor who picks a provider is asked only for their company name, and gets a trial organisation.
Register this redirect URI with each provider, using your real web address in production:

```
<WEB_URL>/api/v1/auth/oauth/google/callback
<WEB_URL>/api/v1/auth/oauth/microsoft/callback
<WEB_URL>/api/v1/auth/oauth/zoho/callback
```

| Provider | Where | Steps |
| --- | --- | --- |
| Google | console.cloud.google.com | Create or pick a project. In *Google Auth Platform → Branding*, fill in the app name and support email (audience *External*). In *Clients*, create an OAuth client of type *Web application* and add the redirect URI. Copy the client ID and secret to `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Scopes: `openid email profile`. Publish the app so anyone can sign in, not only test users. |
| Microsoft | entra.microsoft.com → App registrations | *New registration*; supported accounts: *any organisational directory and personal Microsoft accounts*; redirect URI platform *Web*. In *Certificates & secrets* create a client secret. Copy the *Application (client) ID* and the secret's value to `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`. Leave `MICROSOFT_TENANT=common`. |
| Zoho | api-console.zoho.in (or your data centre's) | *Add client → Server-based applications*; homepage is your web address, authorised redirect URI as above. Copy the client ID and secret to `ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET`. Set `ZOHO_ACCOUNTS_URL` to your data centre (`https://accounts.zoho.in`, `.com`, `.eu`, …). |

Check with `GET /api/v1/auth/providers`: it lists the providers that are configured.

One organisation per person: sign-up needs a mobile number, and is refused (`409 EMAIL_TAKEN` / `MOBILE_TAKEN`) when the
email belongs to a user of any organisation or the mobile number (last 10 digits) to any organisation. People join a
second organisation by invitation.

## The Nimit360 superadmin portal

Organisations, trials and subscriptions are managed from a separate app (the `Nimit360Superadmin` project), not from the CRM.
It has its own server, login and two-factor authentication, and the CRM exposes no route for it. It connects to this
database as a login in the `crm_platform` role, which may only execute the `platform_*` functions
(migration `20270114000000_platform_access`): list organisations with their users, and set an organisation's plan,
trial, subscription dates, licences and status. It cannot read CRM records.

What the CRM does with what the portal sets:

- **Trial or subscription ended**: the organisation is read-only. Everyone can still sign in, view and export, but changes
  are refused with `403 SUBSCRIPTION_EXPIRED` and a banner explains why. Extending the date restores everything at once.
- **Suspended**: no one in the organisation can sign in, refresh a session or use the API (`401 TENANT_SUSPENDED`) until it is reactivated.
