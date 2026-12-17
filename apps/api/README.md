# API

NestJS modular monolith. Phase 1 foundation: auth, the five permission layers, audit timeline,
gapless numbering, issuing entities, custom fields, list filters, global search, and Accounts as the
reference module.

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
  Write a new migration by diffing the up-to-date dev database against the schema:
  `npx prisma migrate diff --from-url postgresql://crm:crm@localhost:5432/crm --to-schema-datamodel prisma/schema.prisma --script`,
  delete the lines that drop the hand-written indexes, save it under `prisma/migrations/<timestamp>_<name>/`,
  and apply with `db:migrate`.
- **Two database roles.** The API connects as `crm_app` (no superuser, no BYPASSRLS), so row-level
  security applies. Migrations run as `crm` via `MIGRATION_DATABASE_URL`.
- **All tenant data goes through `DatabaseService.tx()`**, which sets `app.tenant_id` and the actor for
  RLS and the audit trigger. A query outside it sees no rows.
- **Audit is written by a database trigger**, not by modules. To audit a new table, add it to the trigger
  list in a migration.
- **Record modules are declared, not hand-written.** Leads, contacts, accounts, deals, products, quotes, sales
  orders and invoices are `ModuleDef`s in `modules/defs.ts` (fields, sections, lookups, related lists, features).
  `core/records` turns each into CRUD routes (`recordController`), validation, scope, field masking, filters,
  paging and `GET /meta/modules/:module`, which the web app renders from. Module-specific rules go in hooks
  (`beforeWrite`, `afterWrite`, `beforeDelete`, `detail`): see `modules/crm/crm.hooks.ts` and
  `modules/documents/documents.service.ts` (tax, numbering, line items, invoice lock).
- To add a field to a standard module: add the column to `schema.prisma` (migration as above) and a `FieldDef`
  to the module's def. To add a module: a model with the standard columns, RLS / audit / search triggers in a
  migration, and a `ModuleDef` in `MODULE_DEFS`.
- **Issued invoices are locked** by the `invoice_lock` triggers as well as the service: only due date, notes,
  terms, owner and custom fields change after issue.
- **Custom fields** live in each record's `customFields` JSONB. `CustomFieldsService.prepareForWrite` validates
  writes; `present` shapes reads (formulas, decimals as strings). Field permissions name them
  `customFields.<apiName>`. A module opts in by registering in `core/custom-fields/registry.ts`.
- **List filters**: `?filter=[{"field":"customFields.region","op":"eq","value":"North"}]` (see `core/crud/filter.ts`).
  Filtering on a hidden field is refused.
- **Search** reads `SearchDocument`, which per-module triggers keep current. To make a module searchable,
  add a `search_index_generic` trigger in a migration and an entry in `SEARCHABLE` (`core/search`).

## Inventory and licences

- **Stock** moves only through goods receipts (`POST /purchase-orders/:id/receive`), deliveries (`POST /sales-orders/:id/deliver`)
  and adjustments (`POST /inventory/adjustments`). Each writes an append-only `StockMovement` with the running balance;
  CHECK constraints keep stock from going negative. Products with `trackSerial` need one serial number per unit,
  stored as `Asset` rows (`/serial-numbers`).
- **Licences** (`Subscription`) are created when a sales order with recurring lines is confirmed. Add-ons
  (`POST /subscriptions/add-on`, preview at `/add-on/preview`) bill pro-rata, actual days, from the start date to
  the end of the current period at the same price and end on the same date. `POST /subscriptions/:id/bill-next` and
  `POST /subscriptions/billing-run` create draft invoices; both are safe to repeat.
- `GET /dashboard` summarises leads, pipeline, quotes, invoices, licences and stock within the caller's scope.

## Sign-up and sign-in

- `POST /auth/signup` creates an organisation on a trial (`TRIAL_DAYS`) with the person as administrator and sends a
  verification email. `SIGNUP_ENABLED=false` turns it off. `POST /auth/login` needs no workspace: an email in several
  organisations gets `409 CHOOSE_WORKSPACE`.
- **Google / Microsoft / Zoho**: set `GOOGLE_CLIENT_ID`/`_SECRET`, `MICROSOFT_CLIENT_ID`/`_SECRET` (`MICROSOFT_TENANT`,
  default `common`), `ZOHO_CLIENT_ID`/`_SECRET` (`ZOHO_ACCOUNTS_URL`). Register the redirect URI
  `<WEB_URL>/api/v1/auth/oauth/<google|microsoft|zoho>/callback` with each provider. A provider without keys is hidden.
- **Email**: with `SMTP_HOST` unset, emails are written to the log. Locally, point it at Mailpit
  (`SMTP_HOST=localhost`, `SMTP_PORT=1025`, inbox at http://localhost:8025).
