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
- **Profiles and roles** (`core/access/access-admin.ts`, `/admin/access/*`, profiles.manage): `GET catalog` (modules, special permissions with labels, each module's fields with mandatory and calculated flags); roles: `GET|POST roles`, `PUT roles/:id` (rename, change whom it reports to: the whole branch's paths move, sharing rules follow; a role cannot report to one below it; `shareWithPeers`), `DELETE roles/:id?transferTo=` (users move to another role, sub-roles report to its parent; the top role stays); profiles: `GET|POST profiles` (a new profile copies `cloneFrom`), `PUT profiles/:id` (name, description, special permissions, every module's rights with view and edit scope, field access; other rights need View, edits only within what it sees, mandatory fields stay editable, nobody removes profile management from their own profile), `DELETE profiles/:id?transferTo=` (custom profiles only). The Administrator profile cannot be changed. **Data visibility** follows the role hierarchy: a profile scope of `SUBORDINATES` shows records owned by users in roles below the caller's, and also in the caller's own role when it shares data with peers (`Role.shareWithPeers`). Private or public is set per module on each profile: `OWN` keeps a module private, `ALL` makes it public to that profile. Products and price books are the shared catalogue (`SHARED_MODULES` in `core/access/catalog.ts`): anyone whose profile can view them sees every record, so quotes and invoices can always pick any product, while editing still follows the profile's edit scope; saving a profile stores their view scope as `ALL`. Role and profile changes apply from the next request.
- **Conversion mapping** (`core/conversion/conversion-mapping.ts`, `GET /admin/conversion-mappings`, `PUT /admin/conversion-mappings/:source/:target`, settings.manage): for each conversion the app makes (lead → account, contact, deal; deal → quote; quote → sales order, invoice; sales order → invoice), which source field fills which **custom field** of the new record, in `ConversionMapping` (RLS). Targets are custom fields only, never formulas: standard fields, GST details, prices, billing terms, service dates, prorata and line items are always carried by the app (`SYSTEM_COPIES` and `DOCUMENT_CARRIED_FIELDS`, which the lead and document conversions use, and the screen shows as fixed). A source may be a one-line standard field or a custom field of a matching type (text fields take text, email, phone, URL, picklist, number and date values; currency and decimal take numbers; date and date-time take each other; picklists take picklist and text values; multi-select takes picklist values; lookups need the same module); a target is mapped at most once. When a record converts, each value is checked like a write and left out if the target cannot take it (a picklist value it lacks, text too long), so the conversion goes through; fields the converting user cannot see (source) or edit (target) are left out. A field deleted or retyped since drops out of the mapping. An existing account chosen on lead conversion is linked, never changed. A quote started from a deal (`GET /deals/:id/quote-draft`, needs view on the deal and create on quotes) is a draft only: the deal's name as subject, its account and contact, the deal link and the mapped custom fields, which the quote form shows and the person can change before saving.
- **Record IDs** (`recordNo`, `core/records/record-ids.ts`, `GET /admin/record-ids`, `PUT /admin/record-ids/:module {prefix, padding, nextNumber?}`, settings.manage): every record of every module has a human ID such as `LD-000123` (defaults LD, CT, AC, DL, PD, QT, SO, IN, VN, PO, SN, TK, MT). The `record_no` database trigger (migration 20270107000000) takes the next number from `RecordSequence` (RLS, one row per organisation and module, locked until the inserting transaction ends) on **every** insert, whatever code path makes the row, and keeps the ID on every update; `(tenantId, recordNo)` is unique. Concurrent creates queue on the counter, a rolled-back create gives its number back, and existing records were numbered in creation order. A prefix is 1–10 upper-case letters, digits or - _ /, starts with a letter, ends with a non-digit (so the number reads as one and IDs cannot collide when the prefix or digits change), and is unique across modules; padding 3–10 digits (a longer number is never cut); the next number only moves forward. A change applies to records created afterwards. The ID is a read-only System field on every module, a default list column, matched by the list's quick search, and indexed for global search (a prefix of the ID matches, ranked first). It is not a GST document number: quotes, orders and invoices keep their own gapless series.
- **Export** (`core/transfer/export.ts`, `GET /exports/:module?filter=&q=&sort=&columns=&format=csv|xlsx`, needs view and export on the module): a CSV (UTF-8 with BOM, CRLF), or with `format=xlsx` an Excel workbook (`core/transfer/xlsx-write.ts`, streamed through fflate's deflate: header row bold, frozen and filterable; numbers as numbers, dates and IST times as Excel dates shown 31-Mar-2027; text always as inline strings, never formulas, so no apostrophe is added and an export imports straight back) of the list's own scope, filters, search and sort, streamed in batches of 500, up to 100,000 records (more → 422 `EXPORT_TOO_LARGE`). `columns` picks and orders them (an address key gives all its parts); the Record ID always comes first; without it every field the caller may see. Fields the profile hides never appear. Values read like the app: lookups and owners by name, states by name, dates `YYYY-MM-DD`, times in IST, Yes/No, multi-select joined with `; `, addresses split into Line 1, Line 2, City, State, PIN code, Country. Text that starts with = + - @ gets a leading apostrophe (CSV injection). Each export writes an `EXPORT` audit event with the row count, format, columns and filter.
- **Import template** (`core/transfer/template.ts`, `GET /imports/template/:module`, needs import): an .xlsx of the columns the caller may import, mandatory ones first and shaded; dropdowns (data validation from a hidden Lists sheet) for picklists and Yes/No fields; date columns formatted as dates; an Instructions sheet saying what each column takes. The importer reads the first visible sheet, so a filled template goes straight back in.
- **Import** (`core/transfer/imports.ts`, `/imports`, needs import on the module, plus create and/or edit for the mode): CSV or Excel (.xlsx) into any module without line items (quotes, orders, invoices and purchase orders: 422 `NOT_IMPORTABLE`). `POST /imports?module=&fileName=` with the file as the body (`Content-Type: text/csv`, up to 10 MB, 50,000 rows, 200 columns; comma, semicolon or tab; quoted cells; BOM; or the .xlsx bytes with `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, read by `core/transfer/xlsx.ts` with fflate: the first visible sheet, shared and inline strings, formula results, TRUE/FALSE, numbers to 15 digits, date-formatted cells as ISO dates; each part is size-checked before it is unzipped; old .xls and password-protected workbooks get a 400 `INVALID_FILE` asking for .xlsx or CSV) stores the rows in `ImportJob`/`ImportRow` (RLS) and returns the headers, a sample and a suggested mapping (column names matched to field labels and keys ignoring case and punctuation). `PUT /imports/:id {mapping, mode: CREATE|UPDATE|UPSERT, matchField, options: {dateOrder: DMY|MDY|YMD, blank: ignore|clear}}` checks every row without writing and returns what will be created, updated, skipped and the problems by line (first 200). `matchField` (Record ID, a text, email, phone, GSTIN or PAN field, or a custom text/email/phone/number field; case ignored) finds the record a row updates, or in CREATE skips rows that exist; a value matching two records is an error. Cells are read the way spreadsheets write them: day-first dates by default (31/03/2027, 31-Mar-2027, Excel serial days; ISO always), times as IST, ₹1,25,000.50 and (500), Yes/No, picklists ignoring case and punctuation (stored spelling kept), states by code or name, websites without https://, owners by email or name, lookups by Record ID or name (two records with that name → error), a deal's stage within its pipeline. `POST /imports/:id/start` runs it in the background as the starting user (audit actor `IMPORT`): every row goes through `RecordsService` like a form save (permissions, scope, validation, layout mandatory and unique fields, field rules, hooks), and a row and its outcome commit in one transaction, so a run stopped by a restart (no heartbeat for 2 minutes → `INTERRUPTED`) resumes with `start` without doing any row twice. One import runs per organisation at a time. `GET /imports/:id` (progress), `GET /imports?module=` (last 30; your own, or all for settings managers), `POST /imports/:id/cancel`, `GET /imports/:id/rows?status=CREATED|UPDATED|SKIPPED|FAILED&after=<line>&limit=` (each row with that result, paged by line: the reason, the Record ID it made, updated or matched, also on a failed update, and the file's cells), `GET /imports/:id/problems?status=` (the same as a CSV sheet: Line, Result, Reason, Record ID, then the file's columns; failed and skipped when no status is given). Skipped rows say why: already exists as LD-000012 (same Email), the match cell is empty, or no record you can see has it, `POST /imports/:id/undo` (needs delete: records it created go to the recycle bin unless changed since; updates stay, their audit trail has the old values). `GET /imports/fields/:module` lists the fields a column can fill. Start, finish and undo are audit events on the module. **Retention** (`core/transfer/retention.ts`, hourly, cross-organisation via the `due_import_purge` SECURITY DEFINER function, then each job in its own organisation's transaction): the rows (the file as uploaded) of a finished, cancelled, failed or undone import are removed `IMPORT_ROW_RETENTION_DAYS` (30) after it ended; an upload never run, or one that stopped with no heartbeat, is cancelled and its rows removed after `IMPORT_ABANDONED_DAYS` (7). The job stays with its counts; `rowsPurgedAt` and `rowsKeptUntil` are on the job, its rows and sheets come back empty, and Undo answers 409 `IMPORT_ROWS_REMOVED`.
- **Tasks and meetings** (`TASK`, `MEETING`, record modules in `modules/defs.ts`, rules in `modules/activities/activity.hooks.ts`; migration 20270110000000): like every module, with lists, board (tasks by status), custom fields, layouts, import and export, search, audit and Record IDs `TK-` and `MT-`. Each links to the contact or lead it is with (`contactId`, `leadId`) and the account, deal, quote, sales order, invoice, purchase order or vendor it is about (one nullable foreign key each, `ON DELETE SET NULL`; `FieldDef.group` `who`/`what` tells forms to show each group as one picker). Linking a deal, quote, order or invoice also links its account, so the account sees it. Linking a contact links the contact's account when the activity is not about another account or record (and a change of contact replaces an account the previous contact brought, never one picked on purpose). A lead's activity links to nothing else (400); the form hides Related to while a lead is picked and clears it when one is. Tasks: subject, due date (required), status (Not Started, In Progress, Waiting for input, Deferred, Completed; the organisation may add values), priority, `completedAt` stamped when the status becomes Completed and cleared when it moves back. Meetings: title, from and to (`endsAt >= startsAt`, also a CHECK), all day, location, status (Planned, Held, Cancelled), host (the owner), agenda, and `participants: [{kind: USER|CONTACT|LEAD, id}]` (`MeetingParticipant`, RLS) replaced as a set on create or update and returned with names and emails on the detail; an invited user gets a read `RecordShare` on the meeting, removed when they are taken off. A module's `features.activities` names the field that points at it (lead, contact, account, deal, quote, sales order, invoice, purchase order, vendor) for its Activities tab. Converting a lead moves its tasks and meetings to the new contact, account and deal, its notes and meeting invitations to the contact.
- **Calls** (`CALL`, Record ID `CL-`; migration 20270111000000): subject, call type (Outbound, Inbound, Missed), status (Scheduled to make one, Completed to log one), call time, duration in minutes (0–1440, a CHECK too; `FieldDef.max`), purpose and result (picklists the organisation may change), owner, the same who/what links as tasks and meetings, notes. Lead conversion moves a lead's calls with its tasks and meetings.
- **Reminders** (`modules/activities/activity.scheduler.ts`): a task reminds at `reminderAt` (any date and time); a meeting or call at its `reminder` choice (None, At start, 5/15/30 minutes, 1 hour or 1 day before), which the hooks turn into `reminderAt` from the start time and keep in step when the start moves. Changing `reminderAt` clears `reminderSentAt`, so a moved reminder goes out again. Every 30 seconds (not in tests: they call `tick()`) the scheduler asks `due_activity_work()` (SECURITY DEFINER, across organisations) for due reminders of open tasks, planned meetings and scheduled calls, claims each with a conditional update in its own transaction and makes a `REMINDER` notification: the task's or call's owner; a meeting's host and invited users. `reminderSentAt` and `repeatedAt` are ignored by the audit trigger, so the timeline only shows changes people made.
- **Repeats**: `repeat` (Never, Daily, Weekly, Monthly, Yearly) and `repeatUntil` on tasks, meetings and calls (`modules/activities/repeat.ts`). Completing a repeating task makes the next one at once; otherwise the scheduler makes it when the due date passes (IST), and a meeting's or call's when it starts. The next occurrence copies the record (links, owner, custom fields, a meeting's participants and shares) with a fresh status, the reminder moved with it, and is the first date still ahead, so a series left alone for a week makes one occurrence, not seven. Monthly and yearly keep the day of the month or fall back to the month's last day (31 Jan → 28 Feb); meetings and calls keep their IST time of day. `repeatedAt` marks a record whose next occurrence exists, so it never repeats twice; a series ends after `repeatUntil`.
- **Notifications** (`modules/activities/notifications.ts`, `Notification`, RLS): one per user; `REMINDER`, `ASSIGNED` (someone else made you the owner of a task, meeting or call) and `INVITED` (you were added to a meeting; not again when it is saved). `GET /notifications?limit=&unread=true` (yours, newest first, with `path` to the record and the `unread` count), `POST /notifications/:id/read` (204; 404 for someone else's), `POST /notifications/read-all`. They are written in the transaction of the change behind them; the scheduler emails each afterwards (`due_notification_mail()`, `emailedAt`), so a write that rolls back neither notifies nor mails.
- **Notes** (`modules/activities/notes.ts`, `Note`, RLS): `GET /notes?module=&recordId=` (newest first, with `can.edit`/`can.delete` per note and `canAdd`), `POST /notes {module, recordId, title?, body}`, `PATCH /notes/:id`, `DELETE /notes/:id`. On any record of any module. Reading needs the profile's Notes view right and sight of the record (else 404); adding, Notes create; editing and deleting, the Notes edit or delete right with its edit scope over the note's author (Own: your notes; Subordinates: also those of people below you; All: anyone's). Each add, edit and delete is an audit event on the record (`NOTE_ADDED`, `NOTE_UPDATED`, `NOTE_DELETED`, with the title and the start of the text), shown on its timeline.
- **List columns** (`core/layouts/list-columns.ts`, `GET|PUT|DELETE /meta/modules/:module/list-columns`): the columns of a module's list page, in order. `PUT {columns, scope}` with `scope: 'me'` (default) keeps the caller's own (`UserListColumns`), `'org'` sets the organisation's default for everyone who has not chosen their own (`ListColumnsDefault`, settings.manage); `DELETE ?scope=me|org` removes it. `GET` returns `columns` with their `source` (user, org or system: the module's built-in list fields), `defaultColumns`, `hasOrgDefault` and `canManageDefault`. Columns are one-line standard fields and custom fields (no text areas or addresses), 1–30, no repeats; a field deleted later drops out. Both tables use RLS; the web app shows only columns for fields the caller's profile may see.
- **Layouts** (`core/layouts`, `GET|PUT|DELETE /admin/layouts/:module`, settings.manage): an organisation's section order, each section's two columns (left and right, `columns: [[...], [...]]`; a plain `fields` list is split left, right, left…, as are layouts saved before columns) and the order of fields in each, renamed standard fields, unique and required standard fields, and unused fields (taken off the layout), in `ModuleLayout` (RLS). Custom fields keep their label, unique and required flags on their definition. System fields cannot be taken off the layout: mandatory, computed and lookup fields, the record's title, owner and territory, and the fields the app's logic reads (`SYSTEM_FIELDS`: GST details and addresses, deal amount and close date, product pricing, tax and stock settings, document status, dates and links). The editor marks them `system: true`; they can still be renamed and moved. **Picklist values**: the layout body's `picklists` sets the values of custom picklists and of the standard picklists marked `editableOptions` (salutation and lead source, shared by every module that has them; lead status, rating, account type, deal type), kept in `PicklistSet` (RLS); values the app writes (`keep`, e.g. lead status New and Converted) and a field's default stay, and status, GST and billing picklists keep the app's values. The editor returns each picklist's values, defaults, kept values, sharing modules and how many live records hold each value. Removing a value never changes records: they keep it, an update that leaves it alone is accepted, records made from another one (conversions, renewals) carry it, and only new choices are refused, and a required field cannot be unused; records missing a required standard field get 400 `VALIDATION_FAILED`. `/meta/modules/:module` serves fields with the layout's section, `column`, `position`, label and `unique`; fields not placed (new custom fields) go to their default section, custom ones to Additional information. Records refuse a duplicate value of a unique standard field (400 `DUPLICATE_VALUE`, case and spaces ignored), and a field cannot be made unique while records share a value (409 `DUPLICATES_EXIST`). The System and Totals sections stay where the app puts them.
- **Field rules** (`core/rules`, `/admin/field-rules`): when a field matches (any of / none of / empty / not empty),
  other fields become mandatory, shown or hidden. `RecordsService` enforces mandatory fields on every create and update
  (422 `FIELD_RULE` with `details.fields`); active rules ship in `/meta/modules/:module` as `fieldRules` for the forms.
- **List filters**: `?filter=[{"field":"customFields.region","op":"eq","value":"North"}]` (see `core/crud/filter.ts`).
  Filtering on a hidden field is refused.
- **Sales order status**: `Delivered` is set by deliveries; setting it by hand is refused (409 `DELIVER_GOODS`) while goods lines are still open, so goods always leave through a delivery with their serial numbers. Invoices link to their deal too (`Invoice.dealId`, a related list on the deal; existing invoices took the deal of their order or quote). Linking a quote or sales order to an order or invoice fills its deal and contact when those are empty.
- **Owner on conversion**: a record a user creates is theirs; one made from another (lead → account, contact, deal; quote → sales order → invoice; sales order → purchase order or licence add-on order; deal → upsell, cross-sell or renewal deal and quote) belongs to the original record's owner, whoever does the work, until someone changes the owner by hand, unless that owner is no longer active (`records.create(module, input, { ownerFrom })`).
- **Search** reads `SearchDocument`, which per-module triggers keep current. To make a module searchable,
  add a `search_index_generic` trigger in a migration and an entry in `SEARCHABLE` (`core/search`). `GET /search?q&modules&limit&perModule`: with `perModule`, up to that many hits from each module (results grouped by module) instead of the best `limit` overall.

## Inventory and licences

- **Stock** moves only through goods receipts (`POST /purchase-orders/:id/receive`), deliveries (`POST /sales-orders/:id/deliver`)
  and adjustments (`POST /inventory/adjustments`). Each writes an append-only `StockMovement` with the running balance;
  CHECK constraints keep stock from going negative. Products with `trackSerial` need one serial number per unit,
  stored as `Asset` rows (`/serial-numbers`). `POST /inventory/serials/check { productId, serials }` says which of a pasted list the product already has on record; `GET /inventory/serials/available?productId&warehouseId&salesOrderId` lists those in stock oldest receipt first (FIFO), each with its goods receipt, purchase order, vendor and received date; with `salesOrderId`, serials bought on a purchase order raised for that sales order are marked `forOrder`.
- **Stock out on delivery or invoice**: `GET|PATCH /admin/inventory-settings { stockOutOn: 'DELIVERY' | 'INVOICE' }` (settings.manage; default DELIVERY). With INVOICE, issuing an invoice (`POST /invoices/:id/issue { invoiceDate?, warehouseId?, lines: [{ lineId, serials }] }`) takes its goods out of stock (movement kind `INVOICE`), with one serial per unit on serial-tracked lines; the serials go to the customer with `Asset.invoiceId`. An order line's `deliveredQty` is shared by challans and invoices, so goods already delivered on a challan are not taken again. Cancelling the invoice puts the goods and serials back (kind `RETURN`) and reopens the order. `GET /invoices/:id/stock` gives the mode, what an issue would take out (`toShip`) and the serial numbers on each line, from the invoice itself or from the order's delivery challans.
- **Document category**: quotes, sales orders and invoices have a `category` (Hardware, Software, AMC, Services). For Software
  and AMC, `subscriptionStart` (default: the document date) and `subscriptionEnd` (default: a year later) set the term of every
  new recurring line; changing them moves the lines, until licences are added. Conversions copy them, and add-on orders take the
  same category and end date, starting on the add-on date.
- **Product categories** decide how a product behaves:
  - *Hardware*: goods (HSN), billed once, stock and serial numbers can be tracked.
  - *Software* and *AMC*: services billed on a **Monthly**, **Quarterly**, **Half-yearly** or **Annual** term. The **price book**
    holds a price per user **per month** for each term sold (`priceMonthly`, `priceQuarterly`, `priceHalfYearly`, `priceAnnual`);
    a line on a term is priced at that rate × the months in one period (₹2,400 a month billed annually = ₹28,800 a line).
    Lines can only use a term the price book has. The default term sets the product's unit price. Subscription term in
    months (default 12), a whole number of the longest term's periods.
  - *Services*: billed once (installation, implementation).
  GST supply type (`productType`) and `billingType` follow the category and cannot be set directly.
- **Recurring lines** on quotes, sales orders and invoices carry `billingTerm` (Monthly or Annual, default the
  product's), `serviceStart`, `serviceEnd` (end of the first billing period) and `termEnd` (end of the subscription).
  `GET /sales-orders/:id/licences` lists each recurring line with the licences added since.
- **Add-ons** (`POST /sales-orders/:id/add-on`, preview at `/add-on/preview`, items `{ lineId, quantity }`) create a
  new sales order of type `Add-on` whose lines point at the original line (`parentLineId`): same price, same billing
  term and the same end date, so renewals stay on one cycle. They bill to the end of the current billing period,
  priced as in *Customer subscriptions* below (price × days left ÷ days in the period). The original order must be
  confirmed; once add-ons exist its lines are locked. The invoice keeps the amount. The licences reach the
  subscription when the add-on invoice is issued.
- **Addresses:** a new quote, order or invoice (or one whose account changes) takes the GSTIN, billing and shipping
  address and states from the account unless the request gives its own.
- `GET /dashboard` summarises leads, pipeline, quotes, invoices, stock and customer licence renewals due in 90
  days, within the caller's scope.

## Customer subscriptions (upsell, cross-sell, renewal)

A **Subscription** is what a customer is running: product, price per user, billing cycle (Monthly or Annual), seats,
start and end date. It is created when the invoice for a new recurring line is issued, and changed only through
**SubscriptionChange** rows, an append-only ledger (NEW, ADD_SEATS, RENEWAL) with the days, amount, deal and invoice
line of each change. Nothing edits seats directly.

**Pro-rata** (`packages/prorata` `prorate()`), all in integer paise, dates only (no times), today in Asia/Kolkata:

```
billing periods follow the term's start day (monthly: the same day each month; annual: each anniversary)
remainingDays = days from the effective date to the end of the current period, both counted, capped at the term end
cycleDays     = days in that whole period (365 or 366 for a year, 28-31 for a month)
perUser       = round_half_up(listPrice × remainingDays / cycleDays)   (rounded once, per user)
subtotal      = perUser × seats
```

Worked example: ₹12,000 per user per year, term 1-Apr-2026 to 31-Mar-2027, 5 users added on 18-Dec-2026:
104/365 days, ₹3,419.18 per user, ₹17,095.90 before GST (CGST + SGST ₹3,077.26, total ₹20,173.16).
Refused: an effective date before the term start or after its end, zero or fractional users, a deal that is not won,
a subscription of another account, one that is cancelled or expired.

Flows, each creating a **new** deal (`kind` UPSELL, CROSS_SELL or RENEWAL, `parentDealId` the won deal) and a quote;
the parent deal is never changed, and its timeline records the new deal:

- `GET /deals/:id/subscriptions`: the deal's subscriptions with their ledger and seats waiting for an invoice.
- `POST /deals/:id/upsell/preview` and `POST /deals/:id/upsell` `{ subscriptionId, seats, effectiveDate, requestKey? }`: add users at
  the subscription's price, to its end date.
- `POST /deals/:id/cross-sell/preview` and `POST /deals/:id/cross-sell` `{ productId, seats, effectiveDate, billingTerm?, alignToSubscriptionId? }`:
  another product at its price-list price; aligned, it ends with the chosen subscription and is priced for the days left.
- `POST /subscriptions/:id/renewal`: the next term at the current seats and price.
- `requestKey` makes a create safe to retry: the same key returns the deal made the first time (`replayed: true`).

Each line keeps a **snapshot** (list price, price used, days, period, end date, seats before) so later price changes never
alter a quote, order or invoice. The quote gets **version 1** with a PDF when it is made; `POST /quotes/:id/versions` saves
another, `GET /quotes/:id/versions` lists them and `GET /quotes/:id/versions/:revision/pdf` downloads one. Versions are
immutable (UPDATE/DELETE revoked).

**When seats change**: on invoice issue (default) or on payment, per organisation:
`GET|PATCH /admin/subscription-settings { seatApplyOn: INVOICE_ISSUED | PAYMENT_CONFIRMED }` (`settings.manage`).
`POST /invoices/:id/confirm-payment` marks an issued invoice Paid and applies what was waiting. `POST /invoices/:id/mark-unpaid` takes a paid invoice back to Issued (licences stay). `POST /invoices/:id/cancel { reason? }` cancels a draft, issued or paid invoice: it keeps its number and amounts, licences it added are taken back with a REVERSAL ledger row, and changes still waiting are voided (`voidedAt`); a renewal that has taken effect cannot be cancelled. Invoicing the same order line again after a cancel counts it again. Applying locks the
subscription row (`SELECT … FOR UPDATE`) and is idempotent: one ledger row per invoice line (unique), applied once, so a
retried or concurrent issue never adds seats twice.

Migrations `20261225000000_subscriptions` and `20261225000100_subscription_order_lines` backfill a subscription for every
recurring line on a confirmed or delivered order, with the licences already added, so existing customers can be upsold
at once. Tests can pin today with `CRM_TODAY=YYYY-MM-DD`.

## Organisation name and logo

The product name (Nimit360) is fixed; each organisation sets its own name and logo (`settings.manage`):

- `GET /admin/organisation`, `PATCH /admin/organisation` `{ name }` (the workspace slug does not change).
- `PUT /admin/organisation/logo` `{ dataUrl }`: PNG, JPEG or WebP up to 512 KB, checked by its bytes (SVG is refused);
  `DELETE /admin/organisation/logo`.
- `GET /branding/:tenantId/logo` serves the image without a token, for `<img>` tags. `/auth/me` returns
  `tenant.logoUrl` with a version, so a new logo shows at once.

## Organisation subscription and users

Each organisation (tenant) has its own Nimit360 plan: `plan` (TRIAL, STARTER, GROWTH, ENTERPRISE), `seats`
(licences bought), `subscriptionStartsAt`/`subscriptionEndsAt` and `trialEndsAt`. Active and invited users each take
a licence; deactivated users do not. All routes need `users.manage`:

- `GET /admin/subscription`: plan, status (Trial, Active, Expired, Suspended), dates, days left, licences total/used/available.
- `GET /admin/users`, `POST /admin/users` (invite: emails a link to choose a password; 409 `NO_FREE_LICENCE` when all
  are taken), `PATCH /admin/users/:id`, `POST /admin/users/:id/resend-invite`.
- `GET /admin/users/:id/ownership`, then `POST /admin/users/:id/deactivate` with optional `transferTo` to hand the
  user's records to a colleague. Sessions and API keys are revoked; the licence is freed.
- `POST /admin/users/:id/activate` takes a free licence again.

Plans and licence counts are not bought inside the CRM. The platform operator sets them with:

```sh
pnpm --filter @crm/api tenant:plan -- --tenant acme --plan GROWTH --seats 25 --starts 2027-01-01 --ends 2027-12-31
pnpm --filter @crm/api tenant:plan -- --tenant acme --trial-ends 2027-01-31   # extend a trial
pnpm --filter @crm/api tenant:plan -- --tenant acme                           # show the current plan
```

It needs `MIGRATION_DATABASE_URL`.

## Sign-up and sign-in

- `POST /auth/signup` creates an organisation on a trial (`TRIAL_DAYS`) with the person as administrator and sends a
  verification email. `SIGNUP_ENABLED=false` turns it off. `POST /auth/login` needs no workspace: an email in several
  organisations gets `409 CHOOSE_WORKSPACE`.
- **Google / Microsoft / Zoho**: set `GOOGLE_CLIENT_ID`/`_SECRET`, `MICROSOFT_CLIENT_ID`/`_SECRET` (`MICROSOFT_TENANT`,
  default `common`), `ZOHO_CLIENT_ID`/`_SECRET` (`ZOHO_ACCOUNTS_URL`). Register the redirect URI
  `<WEB_URL>/api/v1/auth/oauth/<google|microsoft|zoho>/callback` with each provider. A provider without keys is hidden.
  An invited user who has not chosen a password yet can also accept by signing in with a provider whose verified
  email is the invited one: the user becomes active and the account is linked (`auth_invited_by_email`). Not where the
  organisation requires 2FA: there the invitation link and a password are needed. The invitation email and page say so.
- **Email**: with `SMTP_HOST` unset, emails are written to the log. Locally, point it at Mailpit
  (`SMTP_HOST=localhost`, `SMTP_PORT=1025`, inbox at http://localhost:8025).
