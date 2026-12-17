# CRM

System of record for quotes, subscriptions and GST invoicing across multiple GSTINs.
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
