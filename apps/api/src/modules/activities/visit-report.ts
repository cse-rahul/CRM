import { Controller, Get, Injectable, Query, Res } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RequestContext } from '../../core/context/request-context';
import { csvSink, xlsxSink } from '../../core/transfer/export';
import { safeText } from '../../core/transfer/csv';
import { XLSX_TYPE } from '../../core/transfer/xlsx';
import { AccessService } from '../../core/access/access.service';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { ZodPipe } from '../../core/validation/zod';
import { MEETING_TYPES } from '../defs';
import { todayIst } from '../subscriptions/pricing';
import { teamUsers } from '../targets/targets';

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const VisitReportQuery = z.object({
  from: zDate.optional(),
  to: zDate.optional(),
  userId: z.string().uuid().optional(),
  type: z.enum(MEETING_TYPES).optional(),
}).strict();
export const VisitExportQuery = VisitReportQuery.extend({ format: z.enum(['csv', 'xlsx']).default('xlsx') }).strict();

/** Start and end (exclusive) of India days as instants. */
const istBounds = (from: string, to: string) => ({
  gte: new Date(Date.parse(`${from}T00:00:00+05:30`)),
  lt: new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000),
});
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * Whom each salesperson met, and why: the meetings of the people the caller follows (themself, the roles below them,
 * those shared with them; everyone for admins), day by day, with purpose, outcome and next step.
 */
@Injectable()
export class VisitReportService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  async report(q: z.infer<typeof VisitReportQuery>) {
    await this.access.assertCan('MEETING', 'view');
    const to = q.to ?? todayIst();
    const from = q.from ?? to;
    if (from > to) throw AppError.badRequest('VALIDATION_FAILED', 'From is after to', [{ path: 'from', message: 'From is after to' }]);
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 92) throw AppError.badRequest('VALIDATION_FAILED', 'Choose at most three months', [{ path: 'to', message: 'At most three months' }]);
    const wide = this.access.hasSystem('users.manage') || this.access.hasSystem('settings.manage');
    const users = await teamUsers(this.db, this.access, 'MEETING', wide);
    const ids = users.map((u) => u.id).filter((id) => !q.userId || id === q.userId);
    const rows = await this.db.tx((tx) => tx.meeting.findMany({
      where: { ownerId: { in: ids }, deletedAt: null, startsAt: istBounds(from, to), status: { not: 'Cancelled' }, ...(q.type ? { meetingType: q.type } : {}) },
      select: {
        id: true, title: true, startsAt: true, status: true, meetingType: true, visitPurpose: true, outcome: true, nextAction: true, followUpDate: true, ownerId: true,
        account: { select: { id: true, name: true } },
        contact: { select: { id: true, firstName: true, lastName: true } },
        lead: { select: { id: true, firstName: true, lastName: true, company: true } },
      },
      orderBy: [{ startsAt: 'asc' }],
      take: 5000,
    }));
    const byUser = new Map(users.map((u) => [u.id, u]));
    const visits = rows.map((m) => ({
      id: m.id, day: istDay(m.startsAt), startsAt: m.startsAt, title: m.title, status: m.status, type: m.meetingType,
      purpose: m.visitPurpose, outcome: m.outcome, nextAction: m.nextAction, followUpDate: m.followUpDate?.toISOString().slice(0, 10) ?? null,
      user: byUser.get(m.ownerId) ?? null,
      customer: m.account ? { kind: 'account' as const, id: m.account.id, name: m.account.name }
        : m.lead ? { kind: 'lead' as const, id: m.lead.id, name: m.lead.company || [m.lead.firstName, m.lead.lastName].filter(Boolean).join(' ') }
          : null,
      contact: m.contact ? { id: m.contact.id, name: [m.contact.firstName, m.contact.lastName].filter(Boolean).join(' ') } : null,
    }));
    const people = users.map((u) => {
      const mine = visits.filter((v) => v.user?.id === u.id);
      return { user: u, visits: mine.length, customers: new Set(mine.map((v) => v.customer?.id).filter(Boolean)).size, held: mine.filter((v) => v.status === 'Held').length };
    }).filter((p) => p.visits);
    const purposes = [...visits.reduce((m, v) => m.set(v.purpose ?? 'Not given', (m.get(v.purpose ?? 'Not given') ?? 0) + 1), new Map<string, number>())]
      .map(([purpose, count]) => ({ purpose, count })).sort((a, b) => b.count - a.count);
    return { from, to, users, visits, people, purposes };
  }

  /** The report's visits as an Excel or CSV file, one row per visit; needs the right to export meetings. */
  async export(q: z.infer<typeof VisitExportQuery>, res: Response) {
    await this.access.assertCan('MEETING', 'export');
    const { format, ...filters } = q;
    const r = await this.report(filters);
    const xlsx = format === 'xlsx';
    res.setHeader('Content-Type', xlsx ? XLSX_TYPE : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customer-visits-${r.from}-to-${r.to}.${xlsx ? 'xlsx' : 'csv'}"`);
    const sink = xlsx ? xlsxSink(res, 'Customer visits') : csvSink(res);
    // CSV cells are guarded against spreadsheet formulas; the Excel writer stores text as text.
    const text = (v: string | null | undefined) => (xlsx ? v ?? '' : safeText(v ?? ''));
    const time = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(11, 16);
    sink.header(['Date', 'Time', 'Salesperson', 'Customer', 'Contact', 'Type', 'Purpose', 'Status', 'Outcome', 'Next action', 'Follow-up date', 'Subject']);
    for (const v of r.visits) {
      sink.row([v.day, time(v.startsAt), text(v.user?.name), text(v.customer?.name), text(v.contact?.name), v.type, text(v.purpose), v.status,
        text(v.outcome), text(v.nextAction), v.followUpDate ?? '', text(v.title)]);
    }
    await this.db.tx(async (tx) => {
      const state = RequestContext.get();
      const p = RequestContext.principal();
      await tx.auditEvent.create({
        data: {
          tenantId: p.tenantId, module: 'MEETING', recordId: randomUUID(), action: 'EXPORT', actorType: p.actorType, actorId: p.userId,
          requestId: state?.requestId ?? null, ip: state?.ip ?? null,
          metadata: { report: 'customer-visits', rows: r.visits.length, format, ...filters } as Prisma.InputJsonValue,
        },
      });
    }).catch(() => undefined);
    sink.end();
  }
}

@Controller('reports/visits')
export class VisitReportController {
  constructor(private readonly svc: VisitReportService) {}

  @Get()
  report(@Query(new ZodPipe(VisitReportQuery)) q: z.infer<typeof VisitReportQuery>) { return this.svc.report(q); }

  @Get('export')
  export(@Query(new ZodPipe(VisitExportQuery)) q: z.infer<typeof VisitExportQuery>, @Res() res: Response) { return this.svc.export(q, res); }
}
