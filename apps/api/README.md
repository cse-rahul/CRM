# API

NestJS modular monolith. Phase 1 foundation: auth, the five permission layers, audit timeline,
gapless numbering, issuing entities, and Accounts as the reference module.

## Run locally

```sh
docker compose -f infra/docker-compose.yml up -d   # from the repo root
pnpm --filter @crm/api build
pnpm --filter @crm/api db:migrate                   # applies prisma/migrations as the owner role
pnpm --filter @crm/api db:seed                      # tenant "default", roles, profiles, admin from .env
pnpm --filter @crm/api start                        # http://localhost:3000/api/v1
pnpm --filter @crm/api test                         # rebuilds the crm_test database, then runs every suite
```

## Rules worth knowing

- **Never run `prisma migrate dev`.** The `database_rules` migration adds things Prisma does not model
  (row-level security, audit trigger, partitions, trigram indexes); `migrate dev` would try to drop them.
  Write new migrations with `prisma migrate diff --from-migrations … --to-schema-datamodel … --script`
  and apply with `db:migrate`.
- **Two database roles.** The API connects as `crm_app` (no superuser, no BYPASSRLS), so row-level
  security applies. Migrations run as `crm` via `MIGRATION_DATABASE_URL`.
- **All tenant data goes through `DatabaseService.tx()`**, which sets `app.tenant_id` and the actor for
  RLS and the audit trigger. A query outside it sees no rows.
- **Audit is written by a database trigger**, not by modules. To audit a new table, add it to the trigger
  list in a migration.
- **Every module follows `modules/accounts`:** `@RequirePermission` on routes, `AccessService.scopeWhere`
  for record scope (404 when out of scope), `mask` / `assertWritable` for field access.
