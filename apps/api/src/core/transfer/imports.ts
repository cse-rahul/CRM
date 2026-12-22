import { Body, Controller, Get, Header, Injectable, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { Prisma, type ImportJob } from '@prisma/client';
import type { Response } from 'express';
import { z, type ZodError } from 'zod';
import { AccessService, CF } from '../access/access.service';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequestContext, type Principal } from '../context/request-context';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { inputSchema } from '../records/fields';
import { fieldErrorMap } from '../validation/error-map';
import { delegateOf, RecordsService } from '../records/records.service';
import type { ModuleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';
import { ADDRESS_PARTS, isImportable, TransferColumnsService, type TransferColumn } from './columns';
import { BOM, CsvError, csvLine, parseCsv, safeText, unsafeText } from './csv';
import { isZip, readXlsx, XLSX_TYPE } from './xlsx';
import { templateWorkbook } from './template';
import { rowsKeptUntil } from './retention';
import { config } from '../../config';
import { LookupResolver } from './lookups';
import { withScheme } from '../records/web-address';
import {
  headerKey, isError, matchOption, matchOptions, parseBoolean, parseDate, parseDateTime, parseInteger, parseNumber, parseState,
  type DateOrder, type Parsed,
} from './values';

type Row = Record<string, unknown>;

export const IMPORT_LIMITS = { maxBytes: 10 * 1024 * 1024, maxRows: 50_000, maxColumns: 200, maxCell: 32_000 };
/** A running import writes a heartbeat; one silent for this long stopped (a restart) and can be resumed. */
const STALE_MS = 2 * 60_000;
const BATCH = 50;
const ISSUE_LIMIT = 200;

export type ImportMode = 'CREATE' | 'UPDATE' | 'UPSERT';
const ROW_STATUSES = ['CREATED', 'UPDATED', 'SKIPPED', 'FAILED'] as const;
export type RowStatus = (typeof ROW_STATUSES)[number];
const RESULT: Record<RowStatus, string> = { CREATED: 'Added', UPDATED: 'Updated', SKIPPED: 'Skipped', FAILED: 'Failed' };
export interface ImportOptions {
  /** Empty cells leave the field as it is (ignore) or clear it (clear), when a row updates a record. */
  blank: 'ignore' | 'clear';
  dateOrder: DateOrder;
}
const DEFAULT_OPTIONS: ImportOptions = { blank: 'ignore', dateOrder: 'DMY' };

const ConfigureBody = z.object({
  /** Column index (as a string) → field key. Columns left out are not imported. */
  mapping: z.record(z.string().regex(/^\d{1,3}$/), z.string().max(80)),
  mode: z.enum(['CREATE', 'UPDATE', 'UPSERT']),
  /** Finds the record a row updates (UPDATE, UPSERT) or skips (CREATE): recordNo, a field or customFields.<apiName>. */
  matchField: z.string().max(80).nullable().optional(),
  options: z.object({ blank: z.enum(['ignore', 'clear']).default('ignore'), dateOrder: z.enum(['DMY', 'MDY', 'YMD']).default('DMY') }).strict().default({}),
}).strict();
type ConfigureBody = z.infer<typeof ConfigureBody>;

interface Plan {
  def: ModuleDef;
  module: ModuleName;
  mode: ImportMode;
  options: ImportOptions;
  mapped: { index: number; col: TransferColumn }[];
  match?: { index: number; col: TransferColumn };
  labels: Map<string, string>;
  createSchema: z.ZodTypeAny;
  updateSchema: z.ZodTypeAny;
  resolver: LookupResolver;
}

interface Converted { input: Row; errors: string[] }
type Action = 'CREATE' | 'UPDATE' | 'SKIP';

const cellsOf = (v: Prisma.JsonValue) => (Array.isArray(v) ? v.map((c) => (typeof c === 'string' ? c : '')) : []);


/**
 * CSV imports into any module without line items. Upload → map columns → check (every row, nothing written) →
 * run in the background → undo. Every row goes through RecordsService, exactly like a form save: permissions,
 * scope, validation, layout rules, hooks and the audit trail (actor IMPORT). A row and its outcome commit in one
 * transaction, so a run that stops (restart, crash) resumes without creating anything twice.
 */
@Injectable()
export class ImportsService {
  /** Runs in this process, so a second start or a resume does not run the same job twice here. */
  private readonly active = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly access: AccessService,
    private readonly columns: TransferColumnsService,
  ) {}

  // ───────────── Fields ─────────────

  async fields(module: ModuleName) {
    const def = this.columns.def(module);
    await this.access.assertCan(module, 'import');
    const cols = await this.columns.columns(module);
    return {
      module, importable: isImportable(def), limits: IMPORT_LIMITS,
      columns: cols.filter((c) => c.importable || c.matchable).map((c) => ({
        key: c.key, label: c.label, type: c.type, required: c.required, importable: c.importable, matchable: c.matchable,
        options: c.options, lookup: c.lookup,
      })),
    };
  }

  /** The Excel template: the columns this person may fill, with dropdowns and an Instructions sheet. */
  async template(module: ModuleName): Promise<{ file: Buffer; name: string }> {
    const def = this.columns.def(module);
    await this.access.assertCan(module, 'import');
    if (!isImportable(def)) throw AppError.unprocessable('NOT_IMPORTABLE', `${def.plural} carry line items and GST, so they are created in the app, not imported`);
    const file = templateWorkbook(def.plural, await this.columns.columns(module));
    return { file, name: `${def.plural.toLowerCase().replace(/\s+/g, '-')}-template.xlsx` };
  }

  // ───────────── Upload ─────────────

  async upload(module: ModuleName, fileName: string, body: unknown) {
    const def = this.columns.def(module);
    await this.access.assertCan(module, 'import');
    if (!isImportable(def)) {
      throw AppError.unprocessable('NOT_IMPORTABLE', `${def.plural} carry line items and GST, so they are created in the app, not imported`);
    }
    const empty = typeof body === 'string' ? !body.length : Buffer.isBuffer(body) ? !body.length : true;
    if (empty) throw AppError.badRequest('EMPTY_FILE', 'Send the CSV or Excel file as the request body (Content-Type: text/csv, or the .xlsx type)');
    const size = typeof body === 'string' ? Buffer.byteLength(body) : (body as Buffer).length;
    if (size > IMPORT_LIMITS.maxBytes) throw AppError.badRequest('FILE_TOO_LARGE', 'The file is larger than 10 MB. Split it into smaller files');
    let parsed: { headers: string[]; rows: string[][] };
    try {
      if (Buffer.isBuffer(body)) {
        const bytes = new Uint8Array(body.buffer, body.byteOffset, body.length);
        // An .xlsx is a zip; anything else sent as bytes is read as CSV text.
        parsed = isZip(bytes) || /\.xlsx?$/i.test(fileName) ? readXlsx(bytes, IMPORT_LIMITS) : parseCsv(new TextDecoder('utf-8').decode(bytes), IMPORT_LIMITS);
      } else {
        parsed = parseCsv(body as string, IMPORT_LIMITS);
      }
    } catch (e) {
      if (e instanceof CsvError) throw AppError.badRequest('INVALID_FILE', e.message);
      throw e;
    }
    const p = RequestContext.principal();
    const job = await this.db.tx(async (tx) => {
      const created = await tx.importJob.create({
        data: { tenantId: p.tenantId, module, createdBy: p.userId, fileName: fileName.slice(0, 200), headers: parsed.headers, totalRows: parsed.rows.length },
      });
      for (let i = 0; i < parsed.rows.length; i += 1000) {
        await tx.importRow.createMany({
          data: parsed.rows.slice(i, i + 1000).map((cells, j) => ({ tenantId: p.tenantId, jobId: created.id, rowNumber: i + j + 2, cells })),
        });
      }
      return created;
    }, { timeoutMs: 120_000 });
    const cols = await this.columns.columns(module);
    return {
      job: this.view(job),
      sample: parsed.rows.slice(0, 5),
      suggested: suggestMapping(parsed.headers, cols),
    };
  }

  // ───────────── Mapping and check ─────────────

  async configure(id: string, body: ConfigureBody) {
    const job = await this.owned(id);
    if (!['MAPPING', 'VALIDATED'].includes(job.status)) throw AppError.conflict('IMPORT_STARTED', 'This import has already run');
    const cols = await this.columns.columns(job.module as ModuleName);
    const byKey = new Map(cols.map((c) => [c.key, c]));
    const headers = job.headers as string[];
    const used = new Set<string>();
    const errors: { path: string; message: string }[] = [];
    for (const [index, key] of Object.entries(body.mapping)) {
      const col = byKey.get(key);
      if (+index >= headers.length) errors.push({ path: `mapping.${index}`, message: 'No such column in the file' });
      else if (!col || (!col.importable && key !== body.matchField)) errors.push({ path: `mapping.${index}`, message: `${headers[+index]}: you cannot import into this field` });
      else if (used.has(key)) errors.push({ path: `mapping.${index}`, message: `Two columns go to ${col.label}. Pick one` });
      used.add(key);
    }
    if (body.mode !== 'CREATE' && !body.matchField) errors.push({ path: 'matchField', message: 'Choose the field that finds the record to update' });
    if (body.matchField) {
      const col = byKey.get(body.matchField);
      if (!col?.matchable) errors.push({ path: 'matchField', message: 'This field cannot find records' });
      else if (!used.has(body.matchField)) errors.push({ path: 'matchField', message: `Map a column to ${col.label} to find records by it` });
    }
    if (body.mode !== 'UPDATE') {
      for (const c of cols) if (c.required && !used.has(c.key)) errors.push({ path: 'mapping', message: `${c.label} is mandatory: map a column to it` });
    }
    if (errors.length) throw AppError.badRequest('VALIDATION_FAILED', errors.map((e) => e.message).join('; '), errors);

    await this.db.tx((tx) => tx.importJob.update({
      where: { id },
      data: { mapping: body.mapping, mode: body.mode, matchField: body.matchField ?? null, options: body.options as Prisma.InputJsonValue, status: 'MAPPING' },
    }));
    const summary = await this.check({ ...job, mapping: body.mapping, mode: body.mode, matchField: body.matchField ?? null, options: body.options as Prisma.JsonValue });
    const saved = await this.db.tx((tx) => tx.importJob.update({ where: { id }, data: { status: 'VALIDATED' } }));
    return { job: this.view(saved), summary };
  }

  /** Every row converted, looked up and matched, nothing written: what will happen, and what is wrong where. */
  private async check(job: ImportJob) {
    const plan = await this.plan(job);
    const issues: { row: number; message: string }[] = [];
    const counts = { create: 0, update: 0, skip: 0, failed: 0 };
    const seen = new Map<string, number>();
    let cursor = 0;
    for (;;) {
      const rows = await this.db.tx((tx) => tx.importRow.findMany({
        where: { jobId: job.id, rowNumber: { gt: cursor } }, orderBy: { rowNumber: 'asc' }, take: 1000, select: { rowNumber: true, cells: true },
      }));
      if (!rows.length) break;
      cursor = rows[rows.length - 1]!.rowNumber;
      const matches = plan.match ? await this.matchMany(plan, rows.map((r) => cellsOf(r.cells)[plan.match!.index] ?? '')) : new Map<string, Row[]>();
      for (const r of rows) {
        const cells = cellsOf(r.cells);
        const key = plan.match ? unsafeText(cells[plan.match.index] ?? '').trim().toLowerCase() : '';
        const found = key ? matches.get(key) ?? [] : [];
        const decided = decide(plan, key, found);
        const note = (message: string) => { if (issues.length < ISSUE_LIMIT) issues.push({ row: r.rowNumber, message }); };
        if (key && plan.mode !== 'UPDATE') {
          const earlier = seen.get(key);
          if (earlier) note(`Same ${plan.match!.col.label} as row ${earlier}: ${plan.mode === 'UPSERT' ? 'this row will update the record that row makes' : 'it will be a second record'}`);
          else seen.set(key, r.rowNumber);
        }
        if ('error' in decided) { counts.failed++; note(decided.error); continue; }
        if (decided.action === 'SKIP') { counts.skip++; continue; }
        const { errors } = await this.convert(plan, cells, decided.existing, decided.action === 'CREATE');
        if (errors.length) { counts.failed++; note(errors.join('; ')); continue; }
        counts[decided.action === 'CREATE' ? 'create' : 'update']++;
      }
    }
    return { total: job.totalRows, ...counts, issues, moreIssues: counts.failed > issues.length };
  }

  // ───────────── Run ─────────────

  async start(id: string) {
    const job = await this.owned(id);
    const status = this.status(job);
    if (status !== 'VALIDATED' && status !== 'INTERRUPTED') {
      throw AppError.conflict('IMPORT_NOT_READY', status === 'MAPPING' ? 'Check the mapping first' : `This import is ${status.toLowerCase()}`);
    }
    if (job.mode !== 'UPDATE') await this.access.assertCan(job.module as ModuleName, 'create');
    if (job.mode !== 'CREATE') await this.access.assertCan(job.module as ModuleName, 'edit');
    const p = RequestContext.principal();
    const claimed = await this.db.tx(async (tx) => {
      // One import at a time per organisation keeps the app responsive for everyone else.
      const busy = await tx.importJob.findFirst({
        where: { id: { not: id }, status: 'RUNNING', heartbeatAt: { gt: new Date(Date.now() - STALE_MS) } }, select: { fileName: true },
      });
      if (busy) throw AppError.conflict('IMPORT_BUSY', `Another import (${busy.fileName}) is running. Start this one when it finishes`);
      const { count } = await tx.importJob.updateMany({
        where: { id, OR: [{ status: 'VALIDATED' }, { status: 'INTERRUPTED' }, { status: 'RUNNING', heartbeatAt: { lt: new Date(Date.now() - STALE_MS) } }] },
        data: { status: 'RUNNING', heartbeatAt: new Date(), startedAt: job.startedAt ?? new Date(), error: null },
      });
      if (count && !job.startedAt) await this.event(tx, job, 'IMPORT_STARTED', { fileName: job.fileName, rows: job.totalRows, mode: job.mode });
      return count;
    });
    if (!claimed) throw AppError.conflict('IMPORT_NOT_READY', 'This import has already started');
    this.launch(id, p);
    return this.view(await this.db.tx((tx) => tx.importJob.findUniqueOrThrow({ where: { id } })));
  }

  /** Runs the job after the response, as the person who started it (actor IMPORT on the audit trail). */
  private launch(id: string, p: Principal): void {
    if (this.active.has(id)) return;
    this.active.add(id);
    const state = { requestId: `import-${id}`, principal: { ...p, actorType: 'IMPORT' as const } };
    void RequestContext.run(state, () => this.run(id))
      .catch(async (e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        await RequestContext.run(state, () => this.db.tx((tx) => tx.importJob.updateMany({
          where: { id, status: 'RUNNING' }, data: { status: 'INTERRUPTED', error: `Stopped: ${message}`.slice(0, 1000) },
        }))).catch(() => undefined);
      })
      .finally(() => this.active.delete(id));
  }

  private async run(id: string): Promise<void> {
    const first = await this.db.tx((tx) => tx.importJob.findUniqueOrThrow({ where: { id } }));
    const plan = await this.plan(first);
    for (;;) {
      const [job, rows] = await this.db.tx((tx) => Promise.all([
        tx.importJob.findUniqueOrThrow({ where: { id }, select: { status: true } }),
        tx.importRow.findMany({ where: { jobId: id, status: 'PENDING' }, orderBy: { rowNumber: 'asc' }, take: BATCH }),
      ]));
      if (job.status !== 'RUNNING') return; // cancelled
      if (!rows.length) break;
      for (const row of rows) await this.processRow(plan, id, row.id, row.rowNumber, cellsOf(row.cells));
      await this.db.tx((tx) => tx.importJob.update({ where: { id }, data: { heartbeatAt: new Date() } }));
    }
    await this.db.tx(async (tx) => {
      const { count } = await tx.importJob.updateMany({ where: { id, status: 'RUNNING' }, data: { status: 'DONE', finishedAt: new Date() } });
      if (count) {
        const done = await tx.importJob.findUniqueOrThrow({ where: { id } });
        await this.event(tx, done, 'IMPORT_FINISHED', { created: done.createdCount, updated: done.updatedCount, skipped: done.skippedCount, failed: done.failedCount });
      }
    });
  }

  private async processRow(plan: Plan, jobId: string, rowId: string, rowNumber: number, cells: string[]): Promise<void> {
    const finish = (tx: Tx, status: 'CREATED' | 'UPDATED' | 'SKIPPED' | 'FAILED', recordId: string | null, message: string | null) => Promise.all([
      tx.importRow.update({ where: { id: rowId }, data: { status, recordId, message: message?.slice(0, 1000) ?? null } }),
      tx.importJob.update({
        where: { id: jobId },
        data: {
          processedRows: { increment: 1 },
          ...(status === 'CREATED' ? { createdCount: { increment: 1 } } : status === 'UPDATED' ? { updatedCount: { increment: 1 } }
            : status === 'SKIPPED' ? { skippedCount: { increment: 1 } } : { failedCount: { increment: 1 } }),
        },
      }),
    ]);
    // The record a row matched: shown with a failed row too (e.g. an update the record refused).
    let matchedId: string | null = null;
    try {
      // Matched now, not at the check: an earlier row of this file may have made the record.
      const key = plan.match ? unsafeText(cells[plan.match.index] ?? '').trim().toLowerCase() : '';
      const found = key ? (await this.matchMany(plan, [key])).get(key) ?? [] : [];
      const decided = decide(plan, key, found);
      if (!('error' in decided)) matchedId = (decided.existing?.id as string | undefined) ?? null;
      if ('error' in decided) { await this.db.tx((tx) => finish(tx, 'FAILED', null, decided.error)); return; }
      if (decided.action === 'SKIP') { await this.db.tx((tx) => finish(tx, 'SKIPPED', decided.existing?.id as string ?? null, decided.reason)); return; }
      const { input, errors } = await this.convert(plan, cells, decided.existing, decided.action === 'CREATE');
      if (errors.length) { await this.db.tx((tx) => finish(tx, 'FAILED', matchedId, errors.join('; '))); return; }
      await this.db.tx(async (tx) => {
        const saved = decided.action === 'CREATE'
          ? await this.records.create(plan.module, input)
          : await this.records.update(plan.module, decided.existing!.id as string, input);
        await finish(tx, decided.action === 'CREATE' ? 'CREATED' : 'UPDATED', saved.id as string, null);
      });
    } catch (e) {
      if (!(e instanceof AppError)) {
        // A database or network failure stops the run (it resumes from this row); a bad row does not.
        if (!/unique|constraint|check_violation|violates/i.test(e instanceof Error ? e.message : '')) throw e;
      }
      const message = e instanceof AppError ? e.message : 'The database refused this row';
      await this.db.tx((tx) => finish(tx, 'FAILED', matchedId, message));
      void rowNumber;
    }
  }

  // ───────────── Stop, undo, errors ─────────────

  async cancel(id: string) {
    await this.owned(id);
    await this.db.tx((tx) => tx.importJob.updateMany({
      where: { id, status: { in: ['RUNNING', 'INTERRUPTED', 'VALIDATED', 'MAPPING'] } }, data: { status: 'CANCELLED', finishedAt: new Date() },
    }));
    return this.get(id);
  }

  /**
   * Undo: the records this import created go to the recycle bin, unless someone changed them since (they stay, and
   * the answer says how many). Records it updated keep their new values; their audit trail shows the old ones.
   */
  async undo(id: string) {
    const job = await this.owned(id);
    if (!['DONE', 'CANCELLED', 'INTERRUPTED'].includes(this.status(job))) throw AppError.conflict('IMPORT_NOT_FINISHED', 'Undo works on an import that has finished or stopped');
    if (job.undoneAt) throw AppError.conflict('IMPORT_UNDONE', 'This import has been undone already');
    if (job.rowsPurgedAt) {
      throw AppError.conflict('IMPORT_ROWS_REMOVED', `Undo works for ${config().IMPORT_ROW_RETENTION_DAYS} days after an import finishes; this one's rows have been removed`);
    }
    const module = job.module as ModuleName;
    await this.access.assertCan(module, 'delete');
    const def = this.columns.def(module);
    let removed = 0;
    let kept = 0;
    let cursor = 0;
    for (;;) {
      const rows = await this.db.tx((tx) => tx.importRow.findMany({
        where: { jobId: id, status: 'CREATED', rowNumber: { gt: cursor } }, orderBy: { rowNumber: 'asc' }, take: 500, select: { rowNumber: true, recordId: true },
      }));
      if (!rows.length) break;
      cursor = rows[rows.length - 1]!.rowNumber;
      for (const r of rows) {
        if (!r.recordId) continue;
        const current = await this.db.tx((tx) => delegateOf(tx, def).findFirst({ where: { id: r.recordId, deletedAt: null }, select: { version: true } }));
        if (!current) continue;
        if (current.version !== 1) { kept++; continue; }
        try {
          await this.records.remove(module, r.recordId);
          removed++;
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          kept++;
        }
      }
    }
    const saved = await this.db.tx(async (tx) => {
      const done = await tx.importJob.update({ where: { id }, data: { status: 'UNDONE', undoneAt: new Date() } });
      await this.event(tx, done, 'IMPORT_UNDONE', { removed, kept });
      return done;
    });
    return { job: this.view(saved), removed, kept };
  }

  /**
   * The file's rows with what happened to each, for some outcomes (default: failed and skipped), as a CSV: the line,
   * the result, the reason, the Record ID made, updated or matched, then the row as it was in the file. Failed rows
   * can be fixed in it and imported again.
   */
  async sheet(id: string, statuses: RowStatus[], res: Response): Promise<void> {
    const job = await this.owned(id);
    const headers = job.headers as string[];
    const suffix = statuses.length === 1 ? RESULT[statuses[0]!].toLowerCase() : 'problems';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${asciiName(job.fileName.replace(/\.(csv|txt|xlsx)$/i, ''))}-${suffix}.csv"`);
    res.write(BOM + csvLine(['Line', 'Result', 'Reason', 'Record ID', ...headers]));
    let after = 0;
    for (;;) {
      const page = await this.rowPage(job, statuses, after, 1000);
      for (const r of page.items) {
        res.write(csvLine([String(r.rowNumber), RESULT[r.status], safeText(r.message ?? ''), r.recordNo ?? '', ...r.cells.map(safeText)]));
      }
      if (page.nextAfter === null) break;
      after = page.nextAfter;
    }
    res.end();
  }

  /** One page of the file's rows with an outcome, for the result screen: line, reason, record, cells. */
  async rows(id: string, statuses: RowStatus[], after: number, limit: number) {
    const job = await this.owned(id);
    return { headers: job.headers as string[], ...(await this.rowPage(job, statuses, after, limit)) };
  }

  private async rowPage(job: ImportJob, statuses: RowStatus[], after: number, limit: number) {
    const rows = await this.db.tx((tx) => tx.importRow.findMany({
      where: { jobId: job.id, status: { in: statuses }, rowNumber: { gt: after } }, orderBy: { rowNumber: 'asc' }, take: limit + 1,
    }));
    const page = rows.slice(0, limit);
    // The Record ID of the record each row made, updated or matched, when the caller can still see it.
    const ids = [...new Set(page.map((r) => r.recordId).filter((v): v is string => !!v))];
    const numbers = new Map<string, string>();
    if (ids.length) {
      const def = this.columns.def(job.module as ModuleName);
      const scope = await this.records.whereFor(def.module, {});
      const found = await this.db.tx((tx) => delegateOf(tx, def).findMany({ where: { AND: [scope, { id: { in: ids } }] }, select: { id: true, recordNo: true } }));
      for (const f of found) numbers.set(f.id as string, String(f.recordNo));
    }
    return {
      items: page.map((r) => ({
        rowNumber: r.rowNumber, status: r.status as RowStatus, message: r.message,
        recordId: r.recordId && numbers.has(r.recordId) ? r.recordId : null, recordNo: r.recordId ? numbers.get(r.recordId) ?? null : null,
        cells: cellsOf(r.cells),
      })),
      nextAfter: rows.length > limit ? page[page.length - 1]!.rowNumber : null,
    };
  }

  async get(id: string) {
    return this.view(await this.owned(id));
  }

  async list(module: ModuleName) {
    await this.access.assertCan(module, 'import');
    const p = RequestContext.principal();
    const admin = p.systemPermissions.includes('settings.manage');
    const jobs = await this.db.tx((tx) => tx.importJob.findMany({
      where: { module, ...(admin ? {} : { createdBy: p.userId }) }, orderBy: { createdAt: 'desc' }, take: 30,
    }));
    const users = await this.db.tx((tx) => tx.user.findMany({ where: { id: { in: [...new Set(jobs.map((j) => j.createdBy))] } }, select: { id: true, name: true } }));
    return jobs.map((j) => ({ ...this.view(j), createdByName: users.find((u) => u.id === j.createdBy)?.name ?? null }));
  }

  // ───────────── Internals ─────────────

  /** The job, if the caller started it or manages settings (and may still import into its module). */
  private async owned(id: string): Promise<ImportJob> {
    const p = RequestContext.principal();
    const job = await this.db.tx((tx) => tx.importJob.findUnique({ where: { id } }));
    if (!job || (job.createdBy !== p.userId && !p.systemPermissions.includes('settings.manage'))) throw AppError.notFound('Import not found');
    await this.access.assertCan(job.module as ModuleName, 'import');
    return job;
  }

  private status(job: ImportJob): string {
    if (job.status === 'RUNNING' && (!job.heartbeatAt || Date.now() - job.heartbeatAt.getTime() > STALE_MS) && !this.active.has(job.id)) return 'INTERRUPTED';
    return job.status;
  }

  private view(job: ImportJob) {
    return {
      id: job.id, module: job.module, fileName: job.fileName, status: this.status(job), mode: job.mode, matchField: job.matchField,
      headers: job.headers, mapping: job.mapping, options: { ...DEFAULT_OPTIONS, ...(job.options as object) },
      totalRows: job.totalRows, processedRows: job.processedRows, createdCount: job.createdCount, updatedCount: job.updatedCount,
      skippedCount: job.skippedCount, failedCount: job.failedCount, error: job.error, createdBy: job.createdBy,
      createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt, undoneAt: job.undoneAt,
      // The file's rows (result sheets, Undo) are kept until rowsKeptUntil, then removed (rowsPurgedAt).
      rowsPurgedAt: job.rowsPurgedAt, rowsKeptUntil: job.rowsPurgedAt ? null : rowsKeptUntil(job),
    };
  }

  private async event(tx: Tx, job: ImportJob, action: string, metadata: Record<string, unknown>): Promise<void> {
    const state = RequestContext.get();
    const p = state?.principal;
    await tx.auditEvent.create({
      data: {
        tenantId: job.tenantId, module: job.module, recordId: job.id, action, actorType: p?.actorType ?? 'SYSTEM', actorId: p?.userId ?? null,
        requestId: state?.requestId ?? null, ip: state?.ip ?? null, metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  private async plan(job: ImportJob): Promise<Plan> {
    const module = job.module as ModuleName;
    const def = this.columns.def(module);
    const cols = await this.columns.columns(module);
    const byKey = new Map(cols.map((c) => [c.key, c]));
    const mapping = (job.mapping ?? {}) as Record<string, string>;
    const mapped = Object.entries(mapping)
      .map(([index, key]) => ({ index: +index, col: byKey.get(key)! }))
      .filter((m) => m.col)
      // A deal's pipeline before its stage: the stage is looked up within the pipeline.
      .sort((a, b) => rank(a.col) - rank(b.col));
    const matchEntry = job.matchField ? mapped.find((m) => m.col.key === job.matchField) : undefined;
    const labels = new Map(cols.map((c) => [c.key, c.label]));
    for (const c of cols) if (c.field) labels.set(c.field.name, c.part ? c.label.split(':')[0]! : c.label);
    return {
      def, module, mode: job.mode as ImportMode, options: { ...DEFAULT_OPTIONS, ...(job.options as Partial<ImportOptions>) },
      mapped, match: matchEntry, labels,
      createSchema: inputSchema(def.fields, 'create'), updateSchema: inputSchema(def.fields, 'update'),
      resolver: new LookupResolver(this.db, this.records, this.access),
    };
  }

  /** Records (in the caller's view scope) whose match field equals each value, ignoring case. */
  private async matchMany(plan: Plan, raw: string[]): Promise<Map<string, Row[]>> {
    const col = plan.match!.col;
    const values = [...new Set(raw.map((v) => unsafeText(v).trim().toLowerCase()).filter(Boolean))];
    const out = new Map<string, Row[]>();
    if (!values.length) return out;
    const scope = await this.records.whereFor(plan.module, {});
    const select: Record<string, true> = { id: true, version: true, recordNo: true };
    for (const f of plan.def.fields) if (f.type === 'address' || f.name === 'pipelineId') select[f.name] = true;
    if (col.custom) select.customFields = true; else select[col.key] = true;
    const table = Prisma.raw(`"${plan.def.delegate[0]!.toUpperCase()}${plan.def.delegate.slice(1)}"`);
    for (let i = 0; i < values.length; i += 200) {
      const chunk = values.slice(i, i + 200);
      const rows = await this.db.tx(async (tx) => {
        let where: Row;
        if (col.custom) {
          // JSON values compare case-sensitively in Prisma, so the candidates come from SQL; scope still filters them.
          const ids = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM ${table} WHERE lower("customFields"->>${col.custom.apiName}) = ANY(${chunk}::text[]) AND "deletedAt" IS NULL`;
          where = { id: { in: ids.map((r) => r.id) } };
        } else {
          where = { [col.key]: { in: chunk, mode: 'insensitive' } };
        }
        return delegateOf(tx, plan.def).findMany({ where: { AND: [scope, where] }, select });
      });
      for (const r of rows) {
        const v = col.custom ? (r.customFields as Row | null)?.[col.custom.apiName] : r[col.key];
        if (v === null || v === undefined) continue;
        const k = String(v).toLowerCase();
        out.set(k, [...(out.get(k) ?? []), r]);
      }
    }
    return out;
  }

  /** One row → the request body a form would send, plus every problem with it. */
  private async convert(plan: Plan, cells: string[], existing: Row | null, creating: boolean): Promise<Converted> {
    const input: Row = {};
    const custom: Row = {};
    const addresses = new Map<string, Row>();
    const errors: string[] = [];
    const clear = !creating && plan.options.blank === 'clear';
    for (const { index, col } of plan.mapped) {
      if (!col.importable) continue;
      const raw = unsafeText(cells[index] ?? '').trim();
      if (col.part) {
        const a = addresses.get(col.field!.name) ?? {};
        if (raw) a[col.part] = col.part === 'stateCode' ? raw : col.part === 'country' ? raw.toUpperCase() : raw;
        else if (clear) a[col.part] = null;
        addresses.set(col.field!.name, a);
        continue;
      }
      if (!raw) {
        if (!clear || col.required) continue;
        if (col.custom) custom[col.custom.apiName] = null; else input[col.key] = null;
        continue;
      }
      const parsed = await this.cell(plan, col, raw, { pipelineId: (input.pipelineId as string | undefined) ?? (existing?.pipelineId as string | undefined) ?? null });
      if (isError(parsed)) { errors.push(parsed.error.startsWith(col.label) ? parsed.error : `${col.label}: ${parsed.error}`); continue; }
      if (col.custom) custom[col.custom.apiName] = parsed.value; else input[col.key] = parsed.value;
    }
    for (const [field, parts] of addresses) {
      const given = Object.entries(parts).filter(([, v]) => v !== null && v !== undefined);
      const before = (existing?.[field] ?? null) as Row | null;
      if (!given.length) {
        if (clear && Object.keys(parts).length === ADDRESS_PARTS.length) input[field] = null;
        continue;
      }
      const merged: Row = { ...(before ?? {}), ...Object.fromEntries(given) };
      for (const [k, v] of Object.entries(parts)) if (v === null) delete merged[k];
      if (typeof merged.stateCode === 'string') {
        const st = parseState(merged.stateCode);
        if (isError(st)) { errors.push(`${plan.labels.get(field)}: ${st.error}`); continue; }
        merged.stateCode = st.value;
      }
      if (typeof merged.pincode === 'string') merged.pincode = merged.pincode.replace(/\s/g, '');
      merged.country ??= 'IN';
      input[field] = merged;
    }
    if (Object.keys(custom).length) input.customFields = custom;
    const schema = creating ? plan.createSchema : plan.updateSchema;
    const result = schema.safeParse(input, { errorMap: IMPORT_ERRORS });
    if (!result.success) errors.push(...zodMessages(result.error, plan.labels));
    // Custom fields are checked again on save (with uniqueness); a missing mandatory one is reported here.
    if (creating) {
      for (const { col } of plan.mapped) {
        if (col.custom && col.required && (custom[col.custom.apiName] === undefined || custom[col.custom.apiName] === null)) errors.push(`${col.label} is required`);
      }
    }
    return { input: result.success ? (result.data as Row) : input, errors: [...new Set(errors)] };
  }

  private async cell(plan: Plan, col: TransferColumn, raw: string, ctx: { pipelineId: string | null }): Promise<Parsed<unknown>> {
    const order = plan.options.dateOrder;
    const scale = (col.custom?.options as { scale?: number } | null)?.scale;
    if (col.lookup) return plan.resolver.resolve(col.lookup, raw, col.label, ctx);
    switch (col.type) {
      case 'text': case 'textarea': case 'phone': case 'TEXT': case 'TEXTAREA': case 'PHONE': return { value: raw };
      case 'url': case 'URL': return { value: withScheme(raw) };
      case 'email': case 'EMAIL': return { value: raw.toLowerCase() };
      case 'gstin': case 'pan': return { value: raw.toUpperCase().replace(/\s/g, '') };
      case 'integer': return parseInteger(raw);
      case 'currency': return parseNumber(raw, { negative: true, maxScale: 2 });
      case 'percent': return parseNumber(raw, { maxScale: 2 });
      case 'quantity': return parseNumber(raw, { maxScale: 3 });
      case 'NUMBER': return parseNumber(raw, { negative: true, maxScale: 0 });
      case 'DECIMAL': return parseNumber(raw, { negative: true, maxScale: scale ?? 2 });
      case 'CURRENCY': return parseNumber(raw, { negative: true, maxScale: 2 });
      case 'date': case 'DATE': return parseDate(raw, order);
      case 'datetime': case 'DATETIME': return parseDateTime(raw, order);
      case 'boolean': case 'BOOLEAN': return parseBoolean(raw);
      case 'picklist': case 'PICKLIST': return matchOption(raw, col.options ?? [], col.label);
      case 'MULTI_PICKLIST': return matchOptions(raw, col.options ?? [], col.label);
      case 'state': return parseState(raw);
      default: return { error: `${col.label} cannot be imported` };
    }
  }
}

const rank = (c: TransferColumn) => (c.lookup === 'PIPELINE' ? 0 : c.lookup === 'PIPELINE_STAGE' ? 2 : 1);

/** What a row does, given the records its match value found. */
function decide(plan: Plan, key: string, found: Row[]):
  { action: Action; existing: Row | null; reason: string } | { error: string } {
  const label = plan.match?.col.label ?? '';
  if (found.length > 1) {
    const ids = found.slice(0, 3).map((r) => r.recordNo).filter(Boolean).join(', ');
    return { error: `${found.length} records have this ${label} (${ids}${found.length > 3 ? ', …' : ''}). Use the Record ID to pick one` };
  }
  const hit = found[0] ?? null;
  switch (plan.mode) {
    case 'CREATE':
      return hit ? { action: 'SKIP', existing: hit, reason: `Already exists as ${String(hit.recordNo ?? 'a record')} (same ${label})` } : { action: 'CREATE', existing: null, reason: '' };
    case 'UPDATE':
      if (!key) return { action: 'SKIP', existing: null, reason: `The ${label} cell is empty, so there is no record to update` };
      return hit ? { action: 'UPDATE', existing: hit, reason: '' } : { action: 'SKIP', existing: null, reason: `No record you can see has this ${label}` };
    case 'UPSERT':
      return hit ? { action: 'UPDATE', existing: hit, reason: '' } : { action: 'CREATE', existing: null, reason: '' };
  }
}

const IMPORT_ERRORS = fieldErrorMap();

function zodMessages(error: ZodError, labels: Map<string, string>): string[] {
  return error.issues.map((i) => {
    const [field, sub] = i.path;
    if (field === 'customFields') return `${labels.get(`${CF}${String(sub)}`) ?? String(sub)}: ${i.message}`;
    const label = labels.get(String(field)) ?? String(field ?? 'Row');
    const part = sub !== undefined ? ADDRESS_PARTS.find((p) => p.part === sub)?.label : undefined;
    const msg = i.code === 'invalid_type' && i.received === 'undefined' ? 'is required' : i.message;
    return `${label}${part ? ` ${part}` : ''}${msg === 'is required' ? ' is required' : `: ${msg}`}`;
  });
}

/** Columns → fields by name: the field's label or key, ignoring case and punctuation ("E-mail" → Email, "Record ID" → recordNo). */
export function suggestMapping(headers: string[], cols: Pick<TransferColumn, 'key' | 'label' | 'importable' | 'matchable'>[]): Record<string, string> {
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  const usable = cols.filter((c) => c.importable || c.key === 'recordNo');
  const aliases: Record<string, string> = { id: 'recordNo', recordid: 'recordNo', recordno: 'recordNo' };
  headers.forEach((h, i) => {
    const k = headerKey(h);
    if (!k) return;
    const col = usable.find((c) => !taken.has(c.key) && (headerKey(c.label) === k || headerKey(c.key) === k || aliases[k] === c.key));
    if (col) { out[String(i)] = col.key; taken.add(col.key); }
  });
  return out;
}

const asciiName = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'import';

const ModuleParam = z.string().transform((m) => m.toUpperCase()).pipe(z.enum(MODULES));
const Statuses = (fallback: RowStatus[]) => z.string().optional()
  .transform((v) => (v ? v.split(',').map((s) => s.trim().toUpperCase()) : fallback))
  .pipe(z.array(z.enum(ROW_STATUSES)).min(1));
const RowsQuery = z.object({
  status: Statuses(['FAILED']),
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const SheetQuery = z.object({ status: Statuses(['FAILED', 'SKIPPED']) });
const UploadQuery = z.object({ module: ModuleParam, fileName: z.string().trim().min(1).max(200).default('import.csv') });

@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get('fields/:module')
  fields(@Param('module', new ZodPipe(ModuleParam)) module: ModuleName) {
    return this.imports.fields(module);
  }

  /** An Excel (.xlsx) template to fill in and import. */
  @Get('template/:module')
  @Header('Cache-Control', 'no-store')
  async template(@Param('module', new ZodPipe(ModuleParam)) module: ModuleName, @Res() res: Response) {
    const t = await this.imports.template(module);
    res.setHeader('Content-Type', XLSX_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${t.name}"`);
    res.end(t.file);
  }

  /** The CSV file is the body (Content-Type: text/csv), up to 10 MB. */
  @Post()
  upload(@Query(new ZodPipe(UploadQuery)) q: z.infer<typeof UploadQuery>, @Body() body: unknown) {
    return this.imports.upload(q.module as ModuleName, q.fileName, body);
  }

  @Get()
  list(@Query('module', new ZodPipe(ModuleParam)) module: ModuleName) {
    return this.imports.list(module);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(id);
  }

  @Put(':id')
  configure(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConfigureBody)) body: ConfigureBody) {
    return this.imports.configure(id, body);
  }

  @Post(':id/start')
  start(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.start(id);
  }

  @Post(':id/cancel')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.cancel(id);
  }

  @Post(':id/undo')
  undo(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.undo(id);
  }

  /** Rows with an outcome (?status=CREATED,UPDATED,SKIPPED,FAILED), paged by line: ?after=<line>&limit=. */
  @Get(':id/rows')
  rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(RowsQuery)) q: z.infer<typeof RowsQuery>) {
    return this.imports.rows(id, q.status, q.after, q.limit);
  }

  /** The same rows as a CSV sheet; failed and skipped ones when no status is given. */
  @Get(':id/problems')
  @Header('Cache-Control', 'no-store')
  problems(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(SheetQuery)) q: z.infer<typeof SheetQuery>, @Res() res: Response) {
    return this.imports.sheet(id, q.status, res);
  }
}
