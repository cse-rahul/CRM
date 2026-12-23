import { Body, Controller, Get, Injectable, Patch, Put, Query } from '@nestjs/common';
import { Decimal } from '@crm/money';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { ZodPipe } from '../../core/validation/zod';
import { todayIst } from '../subscriptions/pricing';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const day = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`;
/** The April–March year a date falls in, by its starting year: 2027-02-10 → 2026. */
export const fyOf = (date: string) => { const [y, m] = date.split('-').map(Number) as [number, number]; return m >= 4 ? y : y - 1; };
const fyLabel = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, '0')}`;

export interface Period { start: string; end: string; label: string }
/** The twelve months of a financial year, April first; `end` is the first day after. */
export function fyMonths(fy: number): Period[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((3 + i) % 12) + 1;
    const y = m >= 4 ? fy : fy + 1;
    const nm = (m % 12) + 1;
    return { start: day(y, m), end: day(nm === 1 ? y + 1 : y, nm), label: `${MONTHS[m - 1]} ${y}` };
  });
}
export function fyQuarters(fy: number): Period[] {
  const ms = fyMonths(fy);
  return [0, 1, 2, 3].map((q) => ({ start: ms[q * 3]!.start, end: ms[q * 3 + 2]!.end, label: `Q${q + 1} (${ms[q * 3]!.label.slice(0, 3)}–${ms[q * 3 + 2]!.label.slice(0, 3)})` }));
}

const TargetItem = z.object({
  userId: z.string().uuid(),
  periodType: z.enum(['Month', 'Quarter']),
  periodStart: z.string().regex(/^\d{4}-\d{2}-01$/, 'A period starts on the 1st of a month'),
  /** Empty removes the target. */
  amount: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/, 'Use an amount like 500000 or 500000.50').nullable(),
}).strict();
export const TargetsBody = z.object({ targets: z.array(TargetItem).min(1).max(2000) }).strict();
export const SettingsBody = z.object({ basis: z.enum(['TAXABLE', 'GRAND_TOTAL']) }).strict();
const FyQuery = z.object({ fy: z.coerce.number().int().min(2000).max(2100).optional() }).strict();

/**
 * The people whose work the caller may follow: everyone for admins (wide) and for the module's scope ALL; else
 * themselves, everyone in the roles below theirs, and those the module's sharing shows.
 */
export async function teamUsers(db: DatabaseService, access: AccessService, module: 'INVOICE' | 'MEETING', wide: boolean) {
  const p = RequestContext.principal();
  const spec = await access.scopeSpec(module, 'view', false);
  const all = spec.all || wide;
  const rolesOr: Prisma.UserWhereInput[] = [{ role: { path: { startsWith: `${p.rolePath}/` } } }];
  if (!all) {
    for (const path of spec.ownerRolesBelow) rolesOr.push({ role: { path: { startsWith: `${path}/` } } });
    for (const path of spec.ownerRoleSubtrees) rolesOr.push({ role: { OR: [{ path }, { path: { startsWith: `${path}/` } }] } });
  }
  return db.tx((tx) => tx.user.findMany({
    where: { status: 'ACTIVE', ...(all ? {} : { OR: [{ id: { in: [p.userId, ...spec.ownerIds] } }, ...rolesOr] }) },
    select: { id: true, name: true, role: { select: { name: true } } },
    orderBy: { name: 'asc' },
  }));
}

interface Cell { start: string; label: string; target: string | null; achieved: string; percent: number | null }

const pct = (achieved: Decimal, target: Decimal | null) => (target && target.greaterThan(0) ? Math.round(achieved.div(target).times(1000).toNumber()) / 10 : null);

/**
 * Sales targets: what each person should invoice in a month or a quarter of the April–March year, and what they
 * did — the issued and paid tax invoices they own, by invoice date, before GST (or with it, per the organisation).
 * Each person sees their own; with wider invoice access, the people under them. Admins set them.
 */
@Injectable()
export class TargetsService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  private canManage() {
    return this.access.hasSystem('users.manage') || this.access.hasSystem('settings.manage');
  }

  /** People whose targets the caller sees: everyone for admins and the invoice scope ALL; else oneself, the roles below, and whom invoice sharing shows. */
  private visibleUsers() {
    return teamUsers(this.db, this.access, 'INVOICE', this.canManage());
  }

  private async basis(): Promise<'TAXABLE' | 'GRAND_TOTAL'> {
    const s = await this.db.tx((tx) => tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { targetBasis: true } }));
    return (s?.targetBasis as 'TAXABLE' | 'GRAND_TOTAL' | undefined) ?? 'TAXABLE';
  }

  /** What each user invoiced per month of the year: Map userId → Map monthStart → amount. */
  private async achieved(userIds: string[], from: string, to: string, basis: 'TAXABLE' | 'GRAND_TOTAL') {
    const rows = userIds.length ? await this.db.tx((tx) => tx.invoice.findMany({
      where: {
        ownerId: { in: userIds }, deletedAt: null, invoiceType: 'Tax invoice', status: { in: ['Issued', 'Paid'] },
        invoiceDate: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${to}T00:00:00Z`) },
      },
      select: { ownerId: true, invoiceDate: true, taxableTotal: true, grandTotal: true },
    })) : [];
    const out = new Map<string, Map<string, Decimal>>();
    for (const r of rows) {
      const month = `${ymd(r.invoiceDate).slice(0, 7)}-01`;
      const byMonth = out.get(r.ownerId) ?? new Map<string, Decimal>();
      out.set(r.ownerId, byMonth);
      byMonth.set(month, (byMonth.get(month) ?? new Decimal(0)).plus(String(basis === 'TAXABLE' ? r.taxableTotal : r.grandTotal)));
    }
    return out;
  }

  async board(q: z.infer<typeof FyQuery>) {
    const fy = q.fy ?? fyOf(todayIst());
    const months = fyMonths(fy);
    const quarters = fyQuarters(fy);
    const [users, basis] = await Promise.all([this.visibleUsers(), this.basis()]);
    const ids = users.map((u) => u.id);
    const [targets, done] = await Promise.all([
      this.db.tx((tx) => tx.salesTarget.findMany({
        where: { userId: { in: ids }, periodStart: { gte: new Date(`${months[0]!.start}T00:00:00Z`), lt: new Date(`${months[11]!.end}T00:00:00Z`) } },
      })),
      this.achieved(ids, months[0]!.start, months[11]!.end, basis),
    ]);
    const tmap = new Map(targets.map((t) => [`${t.userId}|${t.periodType}|${ymd(t.periodStart)}`, new Decimal(t.amount.toString())]));
    const zero = () => new Decimal(0);
    const totals = { target: zero(), achieved: zero() };
    const rows = users.map((u) => {
      const mine = done.get(u.id) ?? new Map<string, Decimal>();
      const monthCells: Cell[] = months.map((m) => {
        const target = tmap.get(`${u.id}|Month|${m.start}`) ?? null;
        const achieved = mine.get(m.start) ?? zero();
        return { start: m.start, label: m.label, target: target?.toFixed(2) ?? null, achieved: achieved.toFixed(2), percent: pct(achieved, target) };
      });
      const quarterCells = quarters.map((qq, i) => {
        const own = tmap.get(`${u.id}|Quarter|${qq.start}`) ?? null;
        const parts = monthCells.slice(i * 3, i * 3 + 3);
        const fromMonths = parts.some((c) => c.target !== null) ? parts.reduce((s, c) => s.plus(c.target ?? 0), zero()) : null;
        const target = own ?? fromMonths;
        const achieved = parts.reduce((s, c) => s.plus(c.achieved), zero());
        return {
          start: qq.start, label: qq.label, target: target?.toFixed(2) ?? null, ownTarget: own !== null,
          achieved: achieved.toFixed(2), percent: pct(achieved, target),
        };
      });
      const yTarget = quarterCells.some((c) => c.target !== null) ? quarterCells.reduce((s, c) => s.plus(c.target ?? 0), zero()) : null;
      const yAchieved = monthCells.reduce((s, c) => s.plus(c.achieved), zero());
      totals.target = totals.target.plus(yTarget ?? 0);
      totals.achieved = totals.achieved.plus(yAchieved);
      return {
        user: { id: u.id, name: u.name, role: u.role?.name ?? null }, months: monthCells, quarters: quarterCells,
        year: { target: yTarget?.toFixed(2) ?? null, achieved: yAchieved.toFixed(2), percent: pct(yAchieved, yTarget) },
      };
    });
    return {
      fy, label: fyLabel(fy), basis, canManage: this.canManage(), today: todayIst(),
      months: months.map(({ start, label }) => ({ start, label })), quarters: quarters.map(({ start, label }) => ({ start, label })),
      users: rows, totals: { target: totals.target.toFixed(2), achieved: totals.achieved.toFixed(2), percent: pct(totals.achieved, totals.target.greaterThan(0) ? totals.target : null) },
    };
  }

  /** The caller's month and quarter so far, for the dashboard. */
  async mine() {
    const p = RequestContext.principal();
    const today = todayIst();
    const fy = fyOf(today);
    const month = fyMonths(fy).find((m) => m.start <= today && today < m.end)!;
    const quarter = fyQuarters(fy).find((m) => m.start <= today && today < m.end)!;
    const basis = await this.basis();
    const [targets, done] = await Promise.all([
      this.db.tx((tx) => tx.salesTarget.findMany({
        where: { userId: p.userId, periodStart: { gte: new Date(`${quarter.start}T00:00:00Z`), lt: new Date(`${quarter.end}T00:00:00Z`) } },
      })),
      this.achieved([p.userId], quarter.start, quarter.end, basis),
    ]);
    const mine = done.get(p.userId) ?? new Map<string, Decimal>();
    const monthTarget = targets.find((t) => t.periodType === 'Month' && ymd(t.periodStart) === month.start);
    const qOwn = targets.find((t) => t.periodType === 'Quarter');
    const qMonths = targets.filter((t) => t.periodType === 'Month');
    const qTarget = qOwn ? new Decimal(qOwn.amount.toString()) : qMonths.length ? qMonths.reduce((s, t) => s.plus(t.amount.toString()), new Decimal(0)) : null;
    const mAch = mine.get(month.start) ?? new Decimal(0);
    const qAch = [...mine.values()].reduce((s, v) => s.plus(v), new Decimal(0));
    const mT = monthTarget ? new Decimal(monthTarget.amount.toString()) : null;
    return {
      basis, today,
      month: { ...month, target: mT?.toFixed(2) ?? null, achieved: mAch.toFixed(2), percent: pct(mAch, mT) },
      quarter: { ...quarter, target: qTarget?.toFixed(2) ?? null, achieved: qAch.toFixed(2), percent: pct(qAch, qTarget) },
    };
  }

  async save(body: z.infer<typeof TargetsBody>) {
    if (!this.canManage()) throw AppError.forbidden('FORBIDDEN', 'Only admins who manage users or settings set targets');
    const p = RequestContext.principal();
    body.targets.forEach((t, i) => {
      const m = Number(t.periodStart.slice(5, 7));
      if (m < 1 || m > 12) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown month', [{ path: `targets.${i}.periodStart`, message: 'Unknown month' }]);
      if (t.periodType === 'Quarter' && ![1, 4, 7, 10].includes(m)) {
        throw AppError.badRequest('VALIDATION_FAILED', 'A quarter starts in April, July, October or January', [{ path: `targets.${i}.periodStart`, message: 'A quarter starts in April, July, October or January' }]);
      }
    });
    await this.db.tx(async (tx) => {
      const ids = [...new Set(body.targets.map((t) => t.userId))];
      const known = new Set((await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((u) => u.id));
      const bad = body.targets.findIndex((t) => !known.has(t.userId));
      if (bad >= 0) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown user', [{ path: `targets.${bad}.userId`, message: 'Unknown user' }]);
      for (const t of body.targets) {
        const key = { tenantId_userId_periodType_periodStart: { tenantId: p.tenantId, userId: t.userId, periodType: t.periodType, periodStart: new Date(`${t.periodStart}T00:00:00Z`) } };
        if (t.amount === null) await tx.salesTarget.deleteMany({ where: key.tenantId_userId_periodType_periodStart });
        else {
          await tx.salesTarget.upsert({
            where: key,
            create: { ...key.tenantId_userId_periodType_periodStart, amount: new Prisma.Decimal(t.amount), updatedById: p.userId },
            update: { amount: new Prisma.Decimal(t.amount), updatedById: p.userId },
          });
        }
      }
    });
    return { saved: body.targets.length };
  }

  async setBasis(body: z.infer<typeof SettingsBody>) {
    if (!this.access.hasSystem('settings.manage')) throw AppError.forbidden('FORBIDDEN', 'You cannot change settings');
    await this.db.tx((tx) => tx.orgSettings.update({ where: { tenantId: RequestContext.principal().tenantId }, data: { targetBasis: body.basis } }));
    return { basis: body.basis };
  }
}

@Controller('targets')
export class TargetsController {
  constructor(private readonly svc: TargetsService) {}

  @Get()
  board(@Query(new ZodPipe(FyQuery)) q: z.infer<typeof FyQuery>) {
    return this.svc.board(q);
  }

  @Get('me')
  mine() {
    return this.svc.mine();
  }

  @Put()
  save(@Body(new ZodPipe(TargetsBody)) body: z.infer<typeof TargetsBody>) {
    return this.svc.save(body);
  }

  @Patch('settings')
  setBasis(@Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>) {
    return this.svc.setBasis(body);
  }
}
