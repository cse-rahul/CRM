import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';
import { COVERAGE_TYPES } from '../defs';
import { recordEvent } from '../subscriptions/events';
import { todayIst } from '../subscriptions/pricing';
import { coverageProblem } from './documents.service';

const OWNED = { ownerField: 'ownerId', ownerRelation: 'owner', territoryField: 'territoryId' };
const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export const CoverageBody = z.object({
  coverageType: z.enum(COVERAGE_TYPES).nullable(),
  coverageStart: zDay.nullable().optional(),
  coverageEnd: zDay.nullable().optional(),
}).strict();
export type CoverageBody = z.infer<typeof CoverageBody>;

export const COVERAGE_STATUSES = ['pending', 'active', 'due', 'expired', 'renewed'] as const;
export type CoverageStatus = (typeof COVERAGE_STATUSES)[number];

export const CoverageQuery = z.object({
  status: z.enum(['all', ...COVERAGE_STATUSES]).optional(),
  type: z.enum(COVERAGE_TYPES).optional(),
  accountId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  /** "Due" means ending within this many days (default 60). */
  within: z.coerce.number().int().min(1).max(365).optional(),
}).strict();
export type CoverageQuery = z.infer<typeof CoverageQuery>;

export interface CoverageRow {
  lineId: string;
  invoice: { id: string; number: string | null; invoiceDate: string };
  account: { id: string; name: string };
  product: { id: string; name: string; category: string } | null;
  description: string;
  quantity: string;
  serials: string[];
  coverageType: string;
  coverageStart: string | null;
  coverageEnd: string | null;
  /** Days from today to the end (negative once it has ended). */
  daysLeft: number | null;
  status: CoverageStatus;
  /** The later line that renews this one (same customer, product and kind of cover). */
  renewedBy: { lineId: string; invoiceId: string; number: string | null; coverageEnd: string | null } | null;
}

/**
 * The warranty and renewals register: every issued invoice line with coverage (hardware warranty, AMC, subscription,
 * support), what it covers until, and whether it is still active, due for renewal, expired or already renewed.
 */
@Injectable()
export class CoverageService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly records: RecordsService) {}

  /** Coverage of one line, set or changed at any time before the invoice is cancelled (the warranty often starts on delivery). */
  async setCoverage(invoiceId: string, lineId: string, body: CoverageBody) {
    await this.access.assertCan('INVOICE', 'edit');
    const next = { coverageType: body.coverageType, coverageStart: body.coverageType ? body.coverageStart ?? null : null, coverageEnd: body.coverageType ? body.coverageEnd ?? null : null };
    const problem = coverageProblem(next);
    if (problem) throw AppError.badRequest('VALIDATION_FAILED', problem.message, [{ path: problem.field, message: problem.message }]);
    await this.db.tx(async (tx) => {
      const inv = await this.records.findVisible(this.records.def('INVOICE'), invoiceId, 'edit');
      if (inv.status === 'Cancelled') throw AppError.conflict('INVOICE_CANCELLED', 'This invoice is cancelled');
      const line = await tx.invoiceLine.findFirst({ where: { id: lineId, invoiceId }, select: { id: true, description: true, coverageType: true, coverageStart: true, coverageEnd: true } });
      if (!line) throw AppError.notFound('Line not found on this invoice');
      await tx.invoiceLine.update({
        where: { id: lineId },
        data: {
          coverageType: next.coverageType,
          coverageStart: next.coverageStart ? new Date(`${next.coverageStart}T00:00:00Z`) : null,
          coverageEnd: next.coverageEnd ? new Date(`${next.coverageEnd}T00:00:00Z`) : null,
        },
      });
      await recordEvent(tx, 'INVOICE', invoiceId, 'COVERAGE_CHANGED', {
        line: line.description.slice(0, 120),
        from: { type: line.coverageType, start: ymd(line.coverageStart), end: ymd(line.coverageEnd) },
        to: { type: next.coverageType, start: next.coverageStart, end: next.coverageEnd },
      });
    });
    return this.records.get('INVOICE', invoiceId);
  }

  async register(q: CoverageQuery) {
    await this.access.assertCan('INVOICE', 'view');
    const scope = await this.access.scopeWhere('INVOICE', 'view', OWNED);
    const today = todayIst();
    const within = q.within ?? 60;
    const dueBy = addDays(today, within);
    const lines = await this.db.tx((tx) => tx.invoiceLine.findMany({
      where: {
        coverageType: { not: null },
        invoice: { ...scope, deletedAt: null, invoiceType: 'Tax invoice', status: { in: ['Issued', 'Paid'] } },
      },
      select: {
        id: true, description: true, quantity: true, serials: true, coverageType: true, coverageStart: true, coverageEnd: true, productId: true,
        product: { select: { id: true, name: true, category: true } },
        invoice: { select: { id: true, number: true, invoiceDate: true, account: { select: { id: true, name: true } } } },
      },
      orderBy: [{ coverageEnd: 'asc' }],
      take: 5000,
    }));

    // A line is renewed by a later one for the same customer, product (or description) and kind of cover.
    const key = (l: (typeof lines)[number]) => `${l.invoice.account.id}|${l.productId ?? l.description.toLowerCase()}|${l.coverageType}`;
    const groups = new Map<string, typeof lines>();
    for (const l of lines) groups.set(key(l), [...(groups.get(key(l)) ?? []), l]);

    const rows: CoverageRow[] = lines.map((l) => {
      const start = ymd(l.coverageStart);
      const end = ymd(l.coverageEnd);
      const later = end ? (groups.get(key(l)) ?? []).find((o) => o.id !== l.id && ymd(o.coverageEnd) && ymd(o.coverageEnd)! > end && (ymd(o.coverageStart) ?? '') >= (start ?? '')) : undefined;
      const status: CoverageStatus = !end ? 'pending' : later ? 'renewed' : end < today ? 'expired' : end <= dueBy ? 'due' : 'active';
      return {
        lineId: l.id,
        invoice: { id: l.invoice.id, number: l.invoice.number, invoiceDate: ymd(l.invoice.invoiceDate)! },
        account: l.invoice.account,
        product: l.product,
        description: l.description,
        quantity: l.quantity.toString(),
        serials: l.serials,
        coverageType: l.coverageType!,
        coverageStart: start,
        coverageEnd: end,
        daysLeft: end ? daysBetween(today, end) : null,
        status,
        renewedBy: later ? { lineId: later.id, invoiceId: later.invoice.id, number: later.invoice.number, coverageEnd: ymd(later.coverageEnd) } : null,
      };
    });

    const summary = Object.fromEntries(COVERAGE_STATUSES.map((s) => [s, 0])) as Record<CoverageStatus, number>;
    for (const r of rows) summary[r.status] += 1;
    const needle = q.q?.toLowerCase();
    const shown = rows.filter((r) => (!q.status || q.status === 'all' || r.status === q.status)
      && (!q.type || r.coverageType === q.type)
      && (!q.accountId || r.account.id === q.accountId)
      && (!needle || [r.description, r.account.name, r.product?.name ?? '', r.invoice.number ?? '', ...r.serials].some((t) => t.toLowerCase().includes(needle))));
    return { today, within, summary, rows: shown.slice(0, 1000), total: shown.length };
  }
}

@Controller()
export class CoverageController {
  constructor(private readonly svc: CoverageService) {}

  @Patch('invoices/:id/lines/:lineId/coverage')
  setCoverage(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @Body(new ZodPipe(CoverageBody)) body: CoverageBody) {
    return this.svc.setCoverage(id, lineId, body);
  }

  @Get('reports/coverage')
  register(@Query(new ZodPipe(CoverageQuery)) q: CoverageQuery) {
    return this.svc.register(q);
  }
}
