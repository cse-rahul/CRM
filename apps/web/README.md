# @crm/web

React 18 + Vite 6 + Tailwind CSS v4 + TanStack Query. Components are shadcn-style: small, written in this repo (`src/components/ui`).

## Run locally

```sh
docker compose -f infra/docker-compose.yml up -d   # Postgres etc.
pnpm --filter @crm/api start                        # API on http://localhost:3000
pnpm --filter @crm/web dev                          # web on http://localhost:5173
```

Vite proxies `/api` to the API, so the browser sees one origin. Sign in with the seed admin from `.env`
(`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`). The organisation slug defaults to `default`; override it with
`VITE_TENANT` or `?tenant=` on the login URL.

## How it talks to the API

- The access token lives in memory only. The refresh token is an httpOnly cookie (`crm_rt`, path `/api/v1/auth`) that
  the API sets when a request carries `X-Token-Transport: cookie`; scripts cannot read it.
- On a 401 the client refreshes once (parallel requests share one refresh) and retries; if that fails the user is
  signed out. See `src/lib/api.ts`.
- Permissions from `GET /auth/me` only hide buttons and fields. The server enforces every rule.
- Edits send only the fields that changed, with `If-Match: "<version>"`; a `STALE_VERSION` conflict offers to reload.

## Pages

Module pages are generic: they read `GET /meta/modules/:module` and render whatever fields, sections, related
lists and actions the API declares, with the caller's field permissions applied.

| Route | What |
| --- | --- |
| `/login` | Email + password, then the authenticator code when the account has 2FA |
| `/:module` (`/leads`, `/contacts`, `/accounts`, `/deals`, `/products`, `/quotes`, `/sales-orders`, `/invoices`) | List: views (All, My, …), filter panel, column chooser, sort, page size; deals also as a kanban board |
| `/:module/new`, `/:module/:id/edit` | Form by section; custom fields; line items with a live GST estimate on documents |
| `/:module/:id` | Details, stage path (deals), line items and totals, related lists, change history; convert lead, quote → sales order → invoice, issue invoice |
| `/settings/custom-fields` | Modules and fields: standard fields and custom fields per module |
| `/settings/pipelines` | Deal stages, probabilities and fields required to enter a stage |
| `/settings/entities` | Company GSTINs and which users may issue documents from each |
| `/settings/users`, `/settings/profiles` | Users, roles, profiles and their permissions |

The list's filter, sort, view, page and mode are kept in the URL, so a filtered list can be bookmarked or shared.
Settings appear only to users with `settings.manage`, `users.manage` or `profiles.manage`; everyone else sees the
same module pages.

Ctrl+K (⌘K) opens global search from anywhere.

## Checks

`pnpm --filter @crm/web test` (Vitest + Testing Library), `typecheck`, `build`.
