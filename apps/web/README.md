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

| Route | What |
| --- | --- |
| `/login` | Email + password, then the authenticator code when the account has 2FA |
| `/accounts` | List with name filter, sort and "Load more" (cursor pages) |
| `/accounts/new`, `/accounts/:id/edit` | Form; GSTIN is checked offline and fills PAN and state; custom fields by type |
| `/accounts/:id` | Details, custom fields, change history |
| `/settings/custom-fields` | Add and archive custom fields (needs `settings.manage`) |

Ctrl+K (⌘K) opens global search from anywhere.

## Checks

`pnpm --filter @crm/web test` (Vitest + Testing Library), `typecheck`, `build`.
