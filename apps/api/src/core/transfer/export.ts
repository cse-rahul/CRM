import { Controller, Get, Header, Injectable, Param, Query, Res } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AccessService } from '../access/access.service';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequestContext } from '../context/request-context';
import { FilterParam } from '../crud/filter';
import { orderBy } from '../crud/list-query';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { isSortable } from '../records/fields';
import { lookupDisplay, moduleDef } from '../records/module-def';
import { delegateOf, RecordsService } from '../records/records.service';
import { ZodPipe } from '../validation/zod';
import { TransferColumnsService, type TransferColumn } from './columns';
import { BOM, csvLine, safeText } from './csv';
import { stateName } from './values';
import { STYLE, XlsxWriter, type XCell } from './xlsx-write';
import { XLSX_TYPE } from './xlsx';

type Row = Record<string, unknown>;

export const MAX_EXPORT_ROWS = 100_000;
const BATCH = 500;
const NUMERIC = new Set(['integer', 'currency', 'percent', 'quantity', 'NUMBER', 'DECIMAL', 'CURRENCY', 'FORMULA']);

/** 2027-03-31 14:05 in Indian time: what people expect to read, and what an import reads back. */
export function istDateTime(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ');
}

const ExportQuery = z.object({
  q: z.string().trim().max(200).optional(),
  filter: FilterParam.optional(),
  sort: z.string().regex(/^-?[A-Za-z]+$/).optional(),
  /** Column keys in order (list columns); every column the caller may see when left out. */
  columns: z.string().max(8000).regex(/^[A-Za-z0-9_.,]*$/).optional(),
  /** csv (the default) or xlsx. */
  format: z.enum(['csv', 'xlsx']).default('csv'),
});
type ExportQuery = z.infer<typeof ExportQuery>;

/** Where export rows go: a CSV text stream (cells already as cellText) or an Excel sheet (cells as cellValue). */
export interface RowSink {
  header(labels: string[]): void;
  row(cells: XCell[]): void;
  end(): void;
}

export function csvSink(res: Response): RowSink {
  return {
    header: (labels) => res.write(BOM + csvLine(labels)),
    row: (cells) => res.write(csvLine(cells.map((v) => String(v ?? '')))),
    end: () => res.end(),
  };
}

export function xlsxSink(res: Response, name: string): RowSink {
  const w = new XlsxWriter((chunk, final) => { res.write(Buffer.from(chunk)); if (final) res.end(); });
  let sheet: ReturnType<XlsxWriter['sheet']> | undefined;
  return {
    header: (labels) => {
      sheet = w.sheet({ name, freezeHeader: true, autoFilter: true, widths: labels.map((l) => Math.max(10, Math.min(40, l.length + 4))) });
      sheet.row(labels, STYLE.header);
    },
    row: (cells) => sheet!.row(cells),
    end: () => w.finish(),
  };
}

/**
 * CSV or Excel export of a module: the list's own scope, filters, search and sort, so a file holds exactly the records its
 * owner sees, and only the fields their profile shows. Streamed in batches, written to the audit trail.
 */
@Injectable()
export class ExportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly access: AccessService,
    private readonly columns: TransferColumnsService,
  ) {}

  async export(module: ModuleName, q: ExportQuery, res: Response): Promise<void> {
    const def = this.columns.def(module);
    await this.access.assertCan(module, 'view');
    await this.access.assertCan(module, 'export');
    const all = await this.columns.columns(module);
    const cols = pick(all, q.columns);
    const where = await this.records.whereFor(module, q);
    const total = await this.db.tx((tx) => delegateOf(tx, def).count({ where }));
    if (total > MAX_EXPORT_ROWS) {
      throw AppError.unprocessable('EXPORT_TOO_LARGE', `${total.toLocaleString('en-IN')} records match. Export up to ${MAX_EXPORT_ROWS.toLocaleString('en-IN')} at a time: filter the list first`);
    }
    const sortable = def.fields.filter(isSortable).map((f) => f.name);
    const order = orderBy(q.sort, sortable, def.defaultSort);
    const include = this.records.includes(def);

    const today = istDateTime(new Date()).slice(0, 10);
    const xlsx = q.format === 'xlsx';
    res.setHeader('Content-Type', xlsx ? XLSX_TYPE : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${def.plural.replace(/\s+/g, '-').toLowerCase()}-${today}.${xlsx ? 'xlsx' : 'csv'}"`);
    res.setHeader('X-Total-Count', String(total));
    const sink = xlsx ? xlsxSink(res, def.plural) : csvSink(res);
    sink.header(cols.map((c) => c.label));
    let cursor: string | undefined;
    let written = 0;
    try {
      for (;;) {
        const rows = await this.db.tx((tx) => delegateOf(tx, def).findMany({
          where, include, orderBy: order, take: BATCH, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }));
        if (!rows.length) break;
        cursor = rows[rows.length - 1]!.id as string;
        const shaped = await Promise.all(rows.map((r) => this.records.out(def, r)));
        const titles = await this.customLookupTitles(cols, shaped);
        for (const r of shaped) sink.row(cols.map((c) => (xlsx ? cellValue(c, r, titles) : cellText(c, r, titles))));
        written += rows.length;
        if (rows.length < BATCH) break;
      }
    } catch (e) {
      // The header is out, so the error cannot become a JSON answer: end the download broken rather than short.
      res.destroy(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    await this.db.tx(async (tx) => {
      const state = RequestContext.get();
      const p = RequestContext.principal();
      await tx.auditEvent.create({
        data: {
          tenantId: p.tenantId, module, recordId: randomUUID(), action: 'EXPORT', actorType: p.actorType, actorId: p.userId,
          requestId: state?.requestId ?? null, ip: state?.ip ?? null,
          metadata: { rows: written, format: q.format, columns: cols.map((c) => c.key), filter: q.filter ?? null, q: q.q ?? null } as Prisma.InputJsonValue,
        },
      });
    }).catch(() => undefined);
    sink.end();
  }

  /** Titles of the records custom lookup fields point at, for this batch. */
  private async customLookupTitles(cols: TransferColumn[], rows: Row[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const wanted = new Map<string, Set<string>>();
    for (const c of cols) {
      if (!c.custom || c.type !== 'LOOKUP' || !c.lookup) continue;
      for (const r of rows) {
        const id = (r.customFields as Row | undefined)?.[c.custom.apiName];
        if (typeof id === 'string') wanted.set(c.lookup, (wanted.get(c.lookup) ?? new Set()).add(id));
      }
    }
    for (const [target, ids] of wanted) {
      const def = moduleDef(target as ModuleName);
      if (!def || !(await this.access.can(def.module, 'view'))) continue;
      const title = def.titleFields[0]!;
      const found = await this.db.tx((tx) => delegateOf(tx, def).findMany({ where: { id: { in: [...ids] } }, select: { id: true, [title]: true, recordNo: true } }));
      for (const f of found) out.set(f.id as string, String(f[title] ?? f.recordNo ?? ''));
    }
    return out;
  }
}

/** Requested keys in their order (an address field gives all its parts), the Record ID first; or every column. */
function pick(all: TransferColumn[], keys: string | undefined): TransferColumn[] {
  if (!keys) return all;
  const chosen: TransferColumn[] = [];
  for (const k of keys.split(',').filter(Boolean)) {
    for (const c of all.filter((x) => x.key === k || (x.part && x.field?.name === k))) if (!chosen.includes(c)) chosen.push(c);
  }
  const id = all.find((c) => c.key === 'recordNo');
  if (id && !chosen.includes(id)) chosen.unshift(id);
  return chosen.length ? chosen : all;
}

/** A cell as CSV text: formulas defused, dates as 2027-03-31 (14:05). */
export function cellText(c: TransferColumn, r: Row, titles: Map<string, string> = new Map()): string {
  if (NUMERIC.has(c.type) && !c.part && !c.field?.lookup) {
    const raw = c.custom ? (r.customFields as Row | undefined)?.[c.custom.apiName] : r[c.key];
    return raw === null || raw === undefined ? '' : String(raw);
  }
  const v = cellValue(c, r, titles);
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return 'date' in v ? v.date : v.dateTime;
  return typeof v === 'number' ? String(v) : safeText(v);
}

/** A cell's value, typed: numbers as numbers and dates as dates (Excel keeps them so); text as it is. */
export function cellValue(c: TransferColumn, r: Row, titles: Map<string, string> = new Map()): XCell {
  if (c.part) {
    const a = r[c.field!.name] as Row | null | undefined;
    const v = a?.[c.part];
    if (v === null || v === undefined) return '';
    return c.part === 'stateCode' ? stateName(String(v)) : String(v);
  }
  const v = c.custom ? (r.customFields as Row | undefined)?.[c.custom.apiName] : r[c.key];
  if (c.field?.lookup) {
    const target = r[c.field.lookup.relation] as Row | null | undefined;
    if (!target) return '';
    const shown = lookupDisplay(c.field.lookup.module).map((k) => target[k]).find((x) => x !== null && x !== undefined && x !== '');
    return String(shown ?? '');
  }
  if (v === null || v === undefined || v === '') return '';
  switch (c.type) {
    case 'boolean': case 'BOOLEAN': return v ? 'Yes' : 'No';
    case 'datetime': case 'DATETIME': { const t = istDateTime(v); return t ? { dateTime: t } : ''; }
    case 'date': case 'DATE': {
      const d = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? { date: d } : d;
    }
    case 'state': return stateName(String(v));
    case 'MULTI_PICKLIST': return Array.isArray(v) ? v.join('; ') : String(v);
    case 'LOOKUP': return titles.get(String(v)) ?? '';
    default:
      if (NUMERIC.has(c.type)) {
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) && String(v).trim() !== '' ? n : String(v);
      }
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

const ModuleParam = z.string().transform((m) => m.toUpperCase()).pipe(z.enum(MODULES));

@Controller('exports')
export class ExportController {
  constructor(private readonly exports: ExportService) {}

  @Get(':module')
  @Header('Cache-Control', 'no-store')
  export(@Param('module', new ZodPipe(ModuleParam)) module: ModuleName, @Query(new ZodPipe(ExportQuery)) q: ExportQuery, @Res() res: Response) {
    return this.exports.export(module, q, res);
  }
}
