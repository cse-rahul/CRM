import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { ZodPipe } from '../../core/validation/zod';
import { todayIst } from '../subscriptions/pricing';
import { teamUsers } from '../targets/targets';

export const VEHICLES = ['Two-wheeler', 'Four-wheeler', 'Public transport', 'Company vehicle'] as const;
type Vehicle = (typeof VEHICLES)[number];
export const DEFAULT_RATES: Record<Vehicle, string> = { 'Two-wheeler': '4.00', 'Four-wheeler': '10.00', 'Public transport': '0.00', 'Company vehicle': '0.00' };

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zRate = z.string().regex(/^\d{1,4}(\.\d{1,2})?$/, 'Use rupees like 4.50');
export const RatesBody = z.object({ rates: z.object(Object.fromEntries(VEHICLES.map((v) => [v, zRate])) as Record<Vehicle, typeof zRate>).strict() }).strict();
export const PeriodQuery = z.object({ from: zDate.optional(), to: zDate.optional() }).strict();
export const ClaimBody = z.object({ from: zDate, to: zDate, notes: z.string().trim().max(2000).nullable().optional() }).strict();
export const ClaimListQuery = z.object({ status: z.enum(['Submitted', 'Approved', 'Rejected', 'Paid']).optional() }).strict();
export const DecideBody = z.object({ note: z.string().trim().max(1000).nullable().optional() }).strict();
export const PayBody = z.object({ reference: z.string().trim().max(200).nullable().optional() }).strict();

export interface ClaimLine { fieldDayId: string; day: string; vehicle: string; km: string; rate: string; amount: string; manual: boolean; manualReason: string | null }

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

const CLAIM_INCLUDE = {
  user: { select: { id: true, name: true, role: { select: { name: true, path: true } } } },
  decidedBy: { select: { id: true, name: true } },
  paidBy: { select: { id: true, name: true } },
} as const;
type ClaimRow = Prisma.ConveyanceClaimGetPayload<{ include: typeof CLAIM_INCLUDE }>;

/**
 * Conveyance for field work: the kilometres of a person's ended field days, at the organisation's rate for the
 * vehicle of each day. Kilometres and rates are copied into the claim when it is made. A manager above the person, or
 * an admin who manages users, approves or rejects; an admin marks it paid. A rejected or withdrawn claim frees its days.
 */
@Injectable()
export class ConveyanceService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  private isAdmin() {
    return this.access.hasSystem('users.manage') || this.access.hasSystem('settings.manage');
  }

  private async rates(tx: Tx): Promise<Record<Vehicle, string>> {
    const s = await tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { conveyanceRates: true } });
    const stored = (s?.conveyanceRates ?? {}) as Record<string, unknown>;
    return Object.fromEntries(VEHICLES.map((v) => [v, typeof stored[v] === 'string' ? (stored[v] as string) : DEFAULT_RATES[v]])) as Record<Vehicle, string>;
  }

  /** Whether the caller may approve or reject this person's claims: someone above them, or an admin; never their own. */
  private canDecide(claimant: { id: string; role: { path: string } | null }) {
    const p = RequestContext.principal();
    if (claimant.id === p.userId) return false;
    if (this.access.hasSystem('users.manage')) return true;
    return !!claimant.role && claimant.role.path.startsWith(`${p.rolePath}/`);
  }

  private present(c: ClaimRow) {
    const p = RequestContext.principal();
    return {
      id: c.id, user: { id: c.user.id, name: c.user.name, role: c.user.role?.name ?? null },
      from: ymd(c.fromDate), to: ymd(c.toDate), status: c.status, lines: c.lines as unknown as ClaimLine[],
      totalKm: c.totalKm.toFixed(2), amount: c.amount.toFixed(2), notes: c.notes, submittedAt: c.submittedAt,
      decidedBy: c.decidedBy, decidedAt: c.decidedAt, decisionNote: c.decisionNote,
      paidBy: c.paidBy, paidAt: c.paidAt, paymentReference: c.paymentReference,
      canDecide: c.status === 'Submitted' && this.canDecide(c.user),
      canPay: c.status === 'Approved' && this.isAdmin(),
      canWithdraw: c.status === 'Submitted' && c.user.id === p.userId,
    };
  }

  /** Lines for the caller's ended field days in the period that are not on a claim yet. */
  private async unclaimed(tx: Tx, from: string, to: string) {
    const rates = await this.rates(tx);
    const days = await tx.fieldDay.findMany({
      where: { userId: RequestContext.principal().userId, claimId: null, endAt: { not: null }, day: { gte: dayDate(from), lte: dayDate(to) } },
      orderBy: { day: 'asc' },
    });
    const lines: ClaimLine[] = days.map((d) => {
      const km = D(d.manualKm ?? d.routeKm ?? 0);
      const rate = D(rates[d.vehicle as Vehicle] ?? '0');
      return {
        fieldDayId: d.id, day: ymd(d.day), vehicle: d.vehicle, km: km.toFixed(2), rate: rate.toFixed(2),
        amount: km.mul(rate).toDecimalPlaces(2).toFixed(2), manual: d.manualKm !== null, manualReason: d.manualReason,
      };
    }).filter((l) => D(l.km).gt(0));
    const totalKm = lines.reduce((s, l) => s.add(l.km), D(0));
    const amount = lines.reduce((s, l) => s.add(l.amount), D(0));
    return { lines, totalKm: totalKm.toFixed(2), amount: amount.toFixed(2) };
  }

  /** The caller's page: rates, unclaimed days in the period (this month by default) and their own claims. */
  async mine(q: z.infer<typeof PeriodQuery>) {
    await this.access.assertCan('MEETING', 'view');
    const today = todayIst();
    const to = q.to ?? today;
    const from = q.from ?? `${today.slice(0, 7)}-01`;
    if (from > to) throw AppError.badRequest('VALIDATION_FAILED', 'From is after to', [{ path: 'from', message: 'From is after to' }]);
    return this.db.tx(async (tx) => {
      const claims = await tx.conveyanceClaim.findMany({ where: { userId: RequestContext.principal().userId }, include: CLAIM_INCLUDE, orderBy: { submittedAt: 'desc' }, take: 100 });
      return {
        from, to, rates: await this.rates(tx), canSetRates: this.access.hasSystem('settings.manage'), isAdmin: this.isAdmin(),
        unclaimed: await this.unclaimed(tx, from, to), claims: claims.map((c) => this.present(c)),
      };
    });
  }

  async create(body: z.infer<typeof ClaimBody>) {
    await this.access.assertCan('MEETING', 'view');
    if (body.from > body.to) throw AppError.badRequest('VALIDATION_FAILED', 'From is after to', [{ path: 'from', message: 'From is after to' }]);
    if (body.to > todayIst()) throw AppError.badRequest('VALIDATION_FAILED', 'A claim cannot run past today', [{ path: 'to', message: 'Not after today' }]);
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      const u = await this.unclaimed(tx, body.from, body.to);
      if (!u.lines.length) throw AppError.conflict('NOTHING_TO_CLAIM', 'No ended field days with kilometres to claim in this period');
      const claim = await tx.conveyanceClaim.create({
        data: {
          tenantId: p.tenantId, userId: p.userId, fromDate: dayDate(body.from), toDate: dayDate(body.to), status: 'Submitted',
          lines: u.lines as unknown as Prisma.InputJsonValue, totalKm: u.totalKm, amount: u.amount, notes: body.notes ?? null,
        },
        include: CLAIM_INCLUDE,
      });
      const ids = u.lines.map((l) => l.fieldDayId);
      const took = await tx.fieldDay.updateMany({ where: { id: { in: ids }, claimId: null }, data: { claimId: claim.id } });
      if (took.count !== ids.length) throw AppError.conflict('CLAIM_CHANGED', 'Some of these days were just claimed; reload and try again');
      return this.present(claim);
    });
  }

  /** Claims of the people the caller follows (their team), for approval and payment. */
  async team(q: z.infer<typeof ClaimListQuery>) {
    await this.access.assertCan('MEETING', 'view');
    const users = await teamUsers(this.db, this.access, 'MEETING', this.isAdmin());
    const me = RequestContext.principal().userId;
    const ids = users.map((u) => u.id).filter((id) => id !== me);
    const rows = await this.db.tx((tx) => tx.conveyanceClaim.findMany({
      where: { userId: { in: ids }, ...(q.status ? { status: q.status } : {}) },
      include: CLAIM_INCLUDE, orderBy: [{ submittedAt: 'desc' }], take: 300,
    }));
    return { claims: rows.map((c) => this.present(c)) };
  }

  private async load(tx: Tx, id: string) {
    const c = await tx.conveyanceClaim.findUnique({ where: { id }, include: CLAIM_INCLUDE });
    if (!c) throw AppError.notFound('Claim not found');
    const p = RequestContext.principal();
    if (c.userId !== p.userId && !this.isAdmin() && !this.canDecide(c.user)) {
      const team = await teamUsers(this.db, this.access, 'MEETING', false);
      if (!team.some((u) => u.id === c.userId)) throw AppError.notFound('Claim not found');
    }
    return c;
  }

  async get(id: string) {
    return this.db.tx(async (tx) => this.present(await this.load(tx, id)));
  }

  async decide(id: string, approve: boolean, body: z.infer<typeof DecideBody>) {
    if (!approve && !body.note) throw AppError.badRequest('VALIDATION_FAILED', 'Say why the claim is rejected', [{ path: 'note', message: 'Give a reason' }]);
    return this.db.tx(async (tx) => {
      const c = await this.load(tx, id);
      if (!this.canDecide(c.user)) throw AppError.forbidden('FORBIDDEN', 'Only a manager above this person, or an admin, decides their claims');
      const done = await tx.conveyanceClaim.updateMany({
        where: { id, status: 'Submitted' },
        data: { status: approve ? 'Approved' : 'Rejected', decidedById: RequestContext.principal().userId, decidedAt: new Date(), decisionNote: body.note ?? null },
      });
      if (!done.count) throw AppError.conflict('CLAIM_DECIDED', 'This claim has already been decided');
      if (!approve) await tx.fieldDay.updateMany({ where: { claimId: id }, data: { claimId: null } });
      return this.present(await this.load(tx, id));
    });
  }

  async pay(id: string, body: z.infer<typeof PayBody>) {
    if (!this.isAdmin()) throw AppError.forbidden('FORBIDDEN', 'Only admins mark claims paid');
    return this.db.tx(async (tx) => {
      await this.load(tx, id);
      const done = await tx.conveyanceClaim.updateMany({
        where: { id, status: 'Approved' },
        data: { status: 'Paid', paidById: RequestContext.principal().userId, paidAt: new Date(), paymentReference: body.reference ?? null },
      });
      if (!done.count) throw AppError.conflict('CLAIM_NOT_APPROVED', 'Only an approved claim can be paid');
      return this.present(await this.load(tx, id));
    });
  }

  /** The person takes back a claim not yet decided; its days can be claimed again. */
  async withdraw(id: string) {
    return this.db.tx(async (tx) => {
      const c = await this.load(tx, id);
      if (c.userId !== RequestContext.principal().userId) throw AppError.forbidden('FORBIDDEN', 'Only the person who made a claim withdraws it');
      if (c.status !== 'Submitted') throw AppError.conflict('CLAIM_DECIDED', 'A decided claim cannot be withdrawn');
      await tx.fieldDay.updateMany({ where: { claimId: id }, data: { claimId: null } });
      await tx.conveyanceClaim.delete({ where: { id } });
      return { withdrawn: true };
    });
  }

  async setRates(body: z.infer<typeof RatesBody>) {
    if (!this.access.hasSystem('settings.manage')) throw AppError.forbidden('FORBIDDEN', 'You cannot change settings');
    const rates = Object.fromEntries(VEHICLES.map((v) => [v, D(body.rates[v]).toFixed(2)]));
    await this.db.tx((tx) => tx.orgSettings.update({ where: { tenantId: RequestContext.principal().tenantId }, data: { conveyanceRates: rates } }));
    return { rates };
  }
}

@Controller('conveyance')
export class ConveyanceController {
  constructor(private readonly svc: ConveyanceService) {}

  @Get()
  mine(@Query(new ZodPipe(PeriodQuery)) q: z.infer<typeof PeriodQuery>) { return this.svc.mine(q); }

  @Get('claims')
  team(@Query(new ZodPipe(ClaimListQuery)) q: z.infer<typeof ClaimListQuery>) { return this.svc.team(q); }

  @Post('claims')
  create(@Body(new ZodPipe(ClaimBody)) body: z.infer<typeof ClaimBody>) { return this.svc.create(body); }

  @Get('claims/:id')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.svc.get(id); }

  @Post('claims/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DecideBody)) body: z.infer<typeof DecideBody>) { return this.svc.decide(id, true, body); }

  @Post('claims/:id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DecideBody)) body: z.infer<typeof DecideBody>) { return this.svc.decide(id, false, body); }

  @Post('claims/:id/pay')
  @HttpCode(200)
  pay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PayBody)) body: z.infer<typeof PayBody>) { return this.svc.pay(id, body); }

  @Delete('claims/:id')
  withdraw(@Param('id', ParseUUIDPipe) id: string) { return this.svc.withdraw(id); }

  @Patch('rates')
  setRates(@Body(new ZodPipe(RatesBody)) body: z.infer<typeof RatesBody>) { return this.svc.setRates(body); }
}
