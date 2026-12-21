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
| `/login` | Email + password (no workspace field), Google / Microsoft / Zoho buttons for whichever the API has keys for, workspace picker when an email belongs to several organisations, then the authenticator code when the account has 2FA |
| `/signup` | Create a workspace on a free trial; `?ticket=` continues a social sign-up without a password |
| `/forgot-password`, `/reset-password?token=`, `/verify-email?token=` | Links from the account emails |
| `/auth/callback` | Where a social sign-in returns; the refresh cookie is already set |
| `/` | Dashboard: KPI tiles, pipeline by stage, invoiced revenue, leads by status, deals closing, renewals due, inventory, setup checklist |
| `/inventory` | Stock on hand by warehouse, stock ledger, adjustments |
| `/:module` (leads, contacts, accounts, deals, products, quotes, sales-orders, invoices, vendors, purchase-orders, serial-numbers) | List: views (All, My, …), filter panel, Columns (`components/records/ColumnChooser.tsx`: drag shown columns into order, or move them up and down; hide them, or show hidden ones found by name; Save keeps them for you on every device; Use the default; those who manage settings can Save as default for everyone or Clear default; a choice an older version kept in this browser moves to the server once), sort, page size, select rows with the checkboxes to delete them in bulk (records that cannot be deleted are listed). **Board** view (`?mode=kanban`, `components/records/KanbanBoard.tsx`): deals by pipeline stage; leads, quotes, sales orders, invoices and purchase orders by status, one column per status value (plus any retired value records still hold), with count and total, the 200 most recently changed records (the filter narrows it). Dropping a card does what that move means (`lib/board.ts`): a plain status change; Paid / mark unpaid on an invoice; or, for moves with their own flow, opens the record with it (`?action=convert|issue|cancel|deliver|receive`: convert a lead, issue or cancel an invoice, deliver an order, receive goods), so their checks and dialogs always apply; moves that cannot happen (a cancelled invoice, Draft straight to Paid, a converted lead) are refused and their columns dim while dragging. On touch screens each card has a Move to… list |
| `/:module/import` | Import from CSV (`pages/records/ImportPage.tsx`, profiles with Import; modules without line items): drop or choose a file (UTF-8, or Windows-1252 as older Excel saves it), Download template, recent imports; then map each column to a field (suggested by name; Record ID to find records), choose Add new / Update existing / Add and update, the field that finds records, the date format and what empty cells do; **Check** every row (nothing saved) shows what will be added, updated, skipped and each problem by line; **Import** runs in the background with live progress (leave the page any time), Stop, Resume after a restart, Rows not imported as CSV, and Undo import. The list's **Import / Export** menu opens it, and Export downloads the view (its filters and sort) with the list's columns or all fields |
| `/:module/new`, `/:module/:id/edit` | Form by section; the Owner starts as the signed-in user on a new record or a clone; custom fields; a category on quotes, orders and invoices, with subscription start and end dates for Software (licences) and AMC that every licence line follows; line items with a live GST estimate on documents |
| `/:module/:id` | Header with key values, a ⋯ menu with Clone (opens a new record prefilled from this one, status reset, lines copied as new) and Delete, a status menu (on invoices: Issued, Paid, mark unpaid, Cancelled, each through its own flow) and a pencil on every overview field to change that one field in place (Enter saves, Esc cancels; field rules ask for mandatory fields in a popup), stage path (deals), tabs for overview, line items and related lists (**New** on a related list opens the form with the parent and the parent's account, contact, deal, quote and sales order already filled in, e.g. a quote from a deal gets the deal's account and contact), activity timeline; convert lead, quote → sales order → invoice (account, contact, deal and quote carry over, and the new record keeps the original owner, whoever converts; so do purchase orders, add-on orders and upsell, cross-sell and renewal deals), issue invoice; product forms that show only the fields for the category (hardware, software, AMC, services), a price book on software and AMC products (price per user per month for monthly, quarterly, half-yearly and annual billing), a billing term per line that takes the price book rate × the months in the period, account billing and shipping addresses filled into quotes, orders and invoices with a "Same as billing address" button; add licences pro-rata on a confirmed order (an add-on order at the same price and end date), see the licences on an order, deliver with serial numbers (on receipts, deliveries and stock adjustments serial numbers are entered in bulk: paste a column from Excel or a list separated by commas, spaces or new lines, scan one after another, or add a range such as SN0001 to SN0050; repeats, numbers already on record and numbers not in stock show before saving; on a delivery or stock removal the serials in stock are grouped by goods receipt with its date, vendor and PO, and can be auto-picked oldest first (FIFO) or from the receipts of a purchase order raised for the order, added a receipt at a time, or clicked one by one) and create a purchase order from a sales order (picking **Delivered** in a sales order's status menu or status field opens the same Deliver dialog, confirming a draft first); receive goods on a purchase order; stock and adjustments on a product; on a won deal, its customer subscriptions with their history and **Add users** / **Cross-sell** / **Renew** (a dialog shows the server's pro-rata price as you type, then creates a new deal and quote), and a banner on upsell, cross-sell and renewal deals linking the parent; quote versions with PDFs; **Confirm payment** on an issued invoice; on invoices, a Serial numbers panel (from the invoice or the order's delivery challans) and, when stock goes out on the invoice, a warehouse and serial picker in the issue dialog |
| `/settings/organisation` | The organisation's name and logo, shown in the sidebar (the product name stays Nimit360), and when added users reach a customer subscription (invoice issued or payment confirmed), and when goods leave stock (delivery challan or invoice issued) |
| `/settings/subscription` | The organisation's own Nimit360 plan (trial or paid), start and renewal dates, licences bought, used and available |
| `/settings/record-ids` | Record IDs (administrators): per module the prefix, digits and next number, with the next ID previewed; prefixes another module uses and numbers that go backwards are refused. Every record shows its ID beside its title |
| `/settings/conversion-mapping` | Conversion mapping (administrators): a tab per conversion (Lead → Account, Contact, Deal; Quote → Sales order, Invoice; Sales order → Invoice); for each custom field of the new record, choose the source field that fills it (only fields of a matching type are offered, standard then custom); required fields left unmapped are flagged; Match fields with the same name; Save mapping. Below, what the app carries across itself (locked): standard fields, GST details, prices, billing terms, service dates and line items |
| `/settings/modules` | Modules and fields (administrators): pick a module, then its layout builder at `/settings/modules/:module` (`/settings/custom-fields` and `/settings/layouts` redirect here). A New fields palette (drag a type onto a section, or click it, to create a custom field there), New section, Unused items (fields taken off the layout; drag or add them back), and dashed sections with a left and a right column of field tiles to drag between (a move shifts only the fields of the column it leaves and the one it enters; forms and detail pages show the same two columns). Each tile's ⋯ menu: Mark as required, Do not allow duplicate values (text, email, phone, web address, GSTIN, PAN and number fields), Edit properties (name, section, API name), Edit picklist values (add, remove, order; how many records hold each value; values the app uses are locked; removed values stay on their records and show as "no longer in the list" on forms, with Add back; Restore the app's values; lead source and salutation are shared with the other modules), Move up/down, Move to left/right column, Remove from layout, and for custom fields Delete field (straight away, after confirming). System fields show a lock: they can be renamed and moved but never removed. Cancel, Save layout, Reset to default. A field created from the palette exists straight away, even if the layout is not saved |
| `/settings/field-rules` | Field rules: when a field has given values, make fields mandatory (asked in a popup), or show or hide them; applied on forms and the status menu on detail pages |
| `/settings/pipelines` | Deal stages, probabilities and fields required to enter a stage |
| `/settings/warehouses` | Warehouses and the default one |
| `/settings/entities` | Company GSTINs and which users may issue documents from each |
| `/settings/users` | Invite users (each takes a licence), change role and profile, resend invitations, deactivate a leaver and hand their records to a colleague (frees the licence), reactivate |
| `/settings/profiles` | Profiles and roles (profiles.manage). Profiles: new profile (copy of another), name and description, module rights (view, create, edit, delete, import, export) with whose records it sees and edits (private — own only, own + subordinates, team, territory, public — all records), a bulk “Sees on every module” control, products and price books marked as the shared catalogue (always seen in full), special permissions, field access per module (hidden, read only, read and write; mandatory fields stay editable); custom profiles can be deleted after moving their users; Administrator is locked. Roles and hierarchy (`?tab=roles`): the tree with its users, add a role below another, edit (name, reports to, share data with peers), delete (users move to another role, sub-roles move up) |

The list's filter, sort, view, page and mode are kept in the URL, so a filtered list can be bookmarked or shared.
Settings appear only to users with `settings.manage`, `users.manage` or `profiles.manage`; everyone else sees the
same module pages.

Ctrl+K (⌘K) opens global search from anywhere. Results are grouped by module (Leads, Contacts, Accounts, Deals, Invoices, …) in sidebar order, five per module with **Show more** to see one module; a module picker beside the box searches just that module.

**Layout and layering.** Below 1024px the sidebar becomes a drawer opened from the header's menu button (closes on navigation, Escape or a tap outside); below 768px the settings pages become a row of pills. The header is its own layer (`relative z-30`) and `main` is `isolate`, so nothing a page positions or makes sticky can cover the header's menus. Popovers and dialogs keep a margin on small screens. Grids that gain columns at a breakpoint start from `grid-cols-1` and custom tracks use `minmax(0,1fr)`, so a wide table or chart inside cannot stretch the page. Hover-only controls use the `can-hover:` variant (a fine pointer that can hover); on touch screens they stay visible.

The product name comes from `VITE_APP_NAME` (default “Nimit360”). Design tokens (brand colours, sidebar ink, canvas, chart colour, shadows) are in `src/index.css`; shared components in `src/components/ui`; charts in `src/components/charts.tsx`.

## Checks

`pnpm --filter @crm/web test` (Vitest + Testing Library), `typecheck`, `build`.
