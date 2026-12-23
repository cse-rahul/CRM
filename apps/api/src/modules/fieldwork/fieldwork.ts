import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';
import { recordEvent } from '../subscriptions/events';
import { todayIst } from '../subscriptions/pricing';
import { teamUsers } from '../targets/targets';
import { haversineMeters, RoutingService, type Point } from './routing';

const Geo = {
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** Metres, as the phone reports it. */
  accuracy: z.number().min(0).max(100_000).transform((v) => Math.round(v)).nullable().optional(),
};
export const StartDayBody = z.object({
  startFrom: z.enum(['Office', 'Home', 'Other']),
  vehicle: z.enum(['Two-wheeler', 'Four-wheeler', 'Public transport', 'Company vehicle']),
  ...Geo,
}).strict();
const zKm = z.string().regex(/^\d{1,4}(\.\d{1,2})?$/, 'Use kilometres like 42.5');
export const EndDayBody = z.object({
  ...Geo,
  manualKm: zKm.nullable().optional(),
  manualReason: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).strict();
export const DayPatch = z.object({
  manualKm: zKm.nullable().optional(),
  manualReason: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).strict();
export const CheckInBody = z.object({
  ...Geo,
  /** Save this spot as the customer's location, when the account has none yet. */
  saveCustomerLocation: z.boolean().optional(),
}).strict();
export const CheckOutBody = z.object({
  ...Geo,
  outcome: z.string().trim().max(5000).nullable().optional(),
  nextAction: z.string().trim().max(300).nullable().optional(),
  followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).strict();
export const VisitQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  userId: z.string().uuid().optional(),
}).strict();

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
/** Start and end (exclusive) of an India day as instants. */
const istBounds = (from: string, to: string) => ({
  gte: new Date(Date.parse(`${from}T00:00:00+05:30`)),
  lt: new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000),
});
const VISIT_SELECT = {
  id: true, title: true, startsAt: true, endsAt: true, status: true, meetingType: true, visitPurpose: true, outcome: true, nextAction: true,
  followUpDate: true, checkInAt: true, checkInLat: true, checkInLng: true, checkInAccuracy: true, checkInDistance: true, onSite: true,
  checkOutAt: true, fieldDayId: true, ownerId: true,
  account: { select: { id: true, name: true, geoLat: true, geoLng: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
} as const;
type VisitRow = Prisma.MeetingGetPayload<{ select: typeof VISIT_SELECT }>;
const presentVisit = (m: VisitRow) => ({
  ...m, followUpDate: ymd(m.followUpDate),
  account: m.account ? { id: m.account.id, name: m.account.name, hasLocation: m.account.geoLat !== null } : null,
});
type DayRow = NonNullable<Awaited<ReturnType<Tx['fieldDay']['findFirst']>>>;
const presentDay = (d: DayRow) => ({
  id: d.id, day: ymd(d.day), startFrom: d.startFrom, vehicle: d.vehicle, startAt: d.startAt, startLat: d.startLat, startLng: d.startLng,
  endAt: d.endAt, endLat: d.endLat, endLng: d.endLng, legs: d.legs, routeKm: d.routeKm?.toFixed(2) ?? null, routeSource: d.routeSource,
  manualKm: d.manualKm?.toFixed(2) ?? null, manualReason: d.manualReason, notes: d.notes, claimId: d.claimId,
  /** What the day counts for: the kilometres entered, else the route. */
  km: (d.manualKm ?? d.routeKm)?.toFixed(2) ?? null,
});

/**
 * The daily sales report in the field. A person starts the day (from the office or home), checks in and out of each
 * customer visit on site, and ends the day; the server keeps the time, the phone gives the place. Each check-in is
 * measured against the customer's saved location; the day's road kilometres run start → check-ins → end.
 * Location is only taken while the person presses a button, never in the background, and only after their consent.
 */
@Injectable()
export class FieldworkService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
    private readonly routing: RoutingService,
  ) {}

  private async consentOrThrow(tx: Tx) {
    const u = await tx.user.findUnique({ where: { id: RequestContext.principal().userId }, select: { locationConsentAt: true } });
    if (!u?.locationConsentAt) throw AppError.conflict('LOCATION_CONSENT', 'Agree to share your location for field visits first');
  }

  async consent(agree: boolean) {
    await this.db.tx((tx) => tx.user.update({ where: { id: RequestContext.principal().userId }, data: { locationConsentAt: agree ? new Date() : null } }));
    return { consent: agree };
  }

  private geofence(tx: Tx) {
    return tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { geofenceMeters: true } }).then((s) => s?.geofenceMeters ?? 300);
  }

  /** My day: whether I agreed to location, the field day, and my field visits planned or checked in today. */
  async today() {
    const p = RequestContext.principal();
    const day = todayIst();
    return this.db.tx(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: p.userId }, select: { locationConsentAt: true } });
      const fieldDay = await tx.fieldDay.findFirst({ where: { userId: p.userId, day: dayDate(day) } });
      const range = istBounds(day, day);
      const visits = await tx.meeting.findMany({
        where: { ownerId: p.userId, deletedAt: null, status: { not: 'Cancelled' }, OR: [{ meetingType: 'Field visit', startsAt: range }, { checkInAt: range }] },
        select: VISIT_SELECT, orderBy: { startsAt: 'asc' },
      });
      return { today: day, consent: !!user?.locationConsentAt, geofenceMeters: await this.geofence(tx), day: fieldDay ? presentDay(fieldDay) : null, visits: visits.map(presentVisit) };
    });
  }

  async startDay(body: z.infer<typeof StartDayBody>) {
    const p = RequestContext.principal();
    await this.access.assertCan('MEETING', 'edit');
    const day = todayIst();
    return this.db.tx(async (tx) => {
      await this.consentOrThrow(tx);
      if (await tx.fieldDay.findFirst({ where: { userId: p.userId, day: dayDate(day) }, select: { id: true } })) {
        throw AppError.conflict('DAY_STARTED', 'Your day has already started');
      }
      const d = await tx.fieldDay.create({
        data: {
          tenantId: p.tenantId, userId: p.userId, day: dayDate(day), startFrom: body.startFrom, vehicle: body.vehicle, startAt: new Date(),
          startLat: body.lat, startLng: body.lng, startAccuracy: body.accuracy ?? null,
        },
      });
      return presentDay(d);
    });
  }

  private async openDay(tx: Tx) {
    const p = RequestContext.principal();
    const d = await tx.fieldDay.findFirst({ where: { userId: p.userId, day: dayDate(todayIst()) } });
    if (!d) throw AppError.conflict('DAY_NOT_STARTED', 'Start your day first');
    if (d.endAt) throw AppError.conflict('DAY_ENDED', 'Your day has ended');
    return d;
  }

  async endDay(body: z.infer<typeof EndDayBody>) {
    if (body.manualKm && !body.manualReason) throw AppError.badRequest('VALIDATION_FAILED', 'Say why the kilometres differ from the route', [{ path: 'manualReason', message: 'Say why, e.g. odometer reading' }]);
    const { day, points, labels } = await this.db.tx(async (tx) => {
      await this.consentOrThrow(tx);
      const d = await this.openDay(tx);
      const visits = await tx.meeting.findMany({
        where: { fieldDayId: d.id, checkInAt: { not: null }, checkInLat: { not: null } },
        select: { title: true, checkInLat: true, checkInLng: true, account: { select: { name: true } } }, orderBy: { checkInAt: 'asc' },
      });
      const pts: Point[] = [{ lat: d.startLat, lng: d.startLng }, ...visits.map((v) => ({ lat: v.checkInLat!, lng: v.checkInLng! })), { lat: body.lat, lng: body.lng }];
      const names = [`Start (${d.startFrom.toLowerCase()})`, ...visits.map((v) => v.account?.name ?? v.title), 'Day end'];
      return { day: d, points: pts, labels: names };
    });
    // Routing runs outside the transaction: it is a network call.
    const legs = await this.routing.legs(points);
    const routeKm = legs.reduce((s, l) => s + l.km, 0);
    const source = legs.some((l) => l.source === 'ESTIMATE') ? 'ESTIMATE' : 'ROAD';
    return this.db.tx(async (tx) => {
      const { count } = await tx.fieldDay.updateMany({
        where: { id: day.id, endAt: null },
        data: {
          endAt: new Date(), endLat: body.lat, endLng: body.lng, endAccuracy: body.accuracy ?? null,
          legs: legs.map((l, i) => ({ from: labels[i], to: labels[i + 1], km: l.km, source: l.source })) as Prisma.InputJsonValue,
          routeKm: new Prisma.Decimal(routeKm.toFixed(2)), routeSource: legs.length ? source : null,
          manualKm: body.manualKm ? new Prisma.Decimal(body.manualKm) : null, manualReason: body.manualReason ?? null, notes: body.notes ?? null,
        },
      });
      if (!count) throw AppError.conflict('DAY_ENDED', 'Your day has ended');
      return presentDay(await tx.fieldDay.findUniqueOrThrow({ where: { id: day.id } }));
    });
  }

  /** Kilometres or notes on one's own ended day, until it is on a conveyance claim. */
  async patchDay(id: string, body: z.infer<typeof DayPatch>) {
    if (body.manualKm && !body.manualReason) throw AppError.badRequest('VALIDATION_FAILED', 'Say why the kilometres differ from the route', [{ path: 'manualReason', message: 'Say why, e.g. odometer reading' }]);
    return this.db.tx(async (tx) => {
      const d = await tx.fieldDay.findFirst({ where: { id, userId: RequestContext.principal().userId } });
      if (!d) throw AppError.notFound('Field day not found');
      if (d.claimId) throw AppError.conflict('DAY_CLAIMED', 'This day is on a conveyance claim');
      const u = await tx.fieldDay.update({
        where: { id },
        data: {
          ...(body.manualKm !== undefined ? { manualKm: body.manualKm ? new Prisma.Decimal(body.manualKm) : null } : {}),
          ...(body.manualReason !== undefined ? { manualReason: body.manualReason } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        },
      });
      return presentDay(u);
    });
  }

  private async ownVisit(tx: Tx, id: string) {
    const row = await this.records.findVisible(this.records.def('MEETING'), id, 'edit');
    if (row.ownerId !== RequestContext.principal().userId) throw AppError.forbidden('NOT_HOST', 'Only the host checks in to a visit');
    const m = await tx.meeting.findUniqueOrThrow({ where: { id }, select: { ...VISIT_SELECT, version: true, accountId: true } });
    if (m.status === 'Cancelled') throw AppError.conflict('VISIT_CANCELLED', 'This visit is cancelled');
    return m;
  }

  async checkIn(id: string, body: z.infer<typeof CheckInBody>) {
    await this.access.assertCan('MEETING', 'edit');
    return this.db.tx(async (tx) => {
      const m = await this.ownVisit(tx, id);
      await this.consentOrThrow(tx);
      if (m.checkInAt) throw AppError.conflict('ALREADY_CHECKED_IN', 'You have already checked in to this visit');
      const day = await this.openDay(tx);
      const fence = await this.geofence(tx);
      let distance: number | null = null;
      let saved = false;
      if (m.account?.geoLat != null && m.account.geoLng != null) {
        distance = Math.round(haversineMeters({ lat: m.account.geoLat, lng: m.account.geoLng }, body));
      } else if (m.account && body.saveCustomerLocation) {
        if ((body.accuracy ?? 9999) > 100) {
          throw AppError.badRequest('VALIDATION_FAILED', 'The location is not precise enough to save as the customer\'s (within 100 m). Try again outdoors.', [{ path: 'accuracy', message: 'Too imprecise' }]);
        }
        if (await this.access.can('ACCOUNT', 'edit')) {
          await tx.account.update({ where: { id: m.account.id }, data: { geoLat: body.lat, geoLng: body.lng } });
          await recordEvent(tx, 'ACCOUNT', m.account.id, 'GEO_SET', { from: 'check-in', meetingId: id, accuracy: body.accuracy ?? null });
          distance = 0;
          saved = true;
        }
      }
      await tx.meeting.update({
        where: { id },
        data: {
          meetingType: 'Field visit', checkInAt: new Date(), checkInLat: body.lat, checkInLng: body.lng, checkInAccuracy: body.accuracy ?? null,
          checkInDistance: distance, onSite: distance === null ? null : distance <= fence, fieldDayId: day.id, version: { increment: 1 },
        },
      });
      await recordEvent(tx, 'MEETING', id, 'CHECKED_IN', { distance, onSite: distance === null ? null : distance <= fence, savedCustomerLocation: saved });
      return presentVisit(await tx.meeting.findUniqueOrThrow({ where: { id }, select: VISIT_SELECT }));
    });
  }

  async checkOut(id: string, body: z.infer<typeof CheckOutBody>) {
    await this.access.assertCan('MEETING', 'edit');
    return this.db.tx(async (tx) => {
      const m = await this.ownVisit(tx, id);
      await this.consentOrThrow(tx);
      if (!m.checkInAt) throw AppError.conflict('NOT_CHECKED_IN', 'Check in to the visit first');
      if (m.checkOutAt) throw AppError.conflict('ALREADY_CHECKED_OUT', 'You have already checked out of this visit');
      await tx.meeting.update({
        where: { id },
        data: {
          checkOutAt: new Date(), checkOutLat: body.lat, checkOutLng: body.lng, status: 'Held', version: { increment: 1 },
          ...(body.outcome !== undefined ? { outcome: body.outcome } : {}),
          ...(body.nextAction !== undefined ? { nextAction: body.nextAction } : {}),
          ...(body.followUpDate !== undefined ? { followUpDate: body.followUpDate ? dayDate(body.followUpDate) : null } : {}),
        },
      });
      await recordEvent(tx, 'MEETING', id, 'CHECKED_OUT', {});
      return presentVisit(await tx.meeting.findUniqueOrThrow({ where: { id }, select: VISIT_SELECT }));
    });
  }

  /** Who visited which customer on which day: field days and visits of the people the caller follows. */
  async report(q: z.infer<typeof VisitQuery>) {
    await this.access.assertCan('MEETING', 'view');
    const to = q.to ?? todayIst();
    const from = q.from ?? to;
    if (from > to) throw AppError.badRequest('VALIDATION_FAILED', 'From is after to', [{ path: 'from', message: 'From is after to' }]);
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 92) throw AppError.badRequest('VALIDATION_FAILED', 'Choose at most three months', [{ path: 'to', message: 'At most three months' }]);
    const wide = this.access.hasSystem('users.manage') || this.access.hasSystem('settings.manage');
    const users = (await teamUsers(this.db, this.access, 'MEETING', wide)).filter((u) => !q.userId || u.id === q.userId);
    const ids = users.map((u) => u.id);
    const { days, visits } = await this.db.tx(async (tx) => ({
      days: await tx.fieldDay.findMany({ where: { userId: { in: ids }, day: { gte: dayDate(from), lte: dayDate(to) } }, orderBy: [{ day: 'desc' }, { startAt: 'asc' }] }),
      visits: await tx.meeting.findMany({
        where: { ownerId: { in: ids }, deletedAt: null, OR: [{ meetingType: 'Field visit', startsAt: istBounds(from, to) }, { checkInAt: istBounds(from, to) }] },
        select: VISIT_SELECT, orderBy: [{ startsAt: 'asc' }],
      }),
    }));
    const byUser = new Map(users.map((u) => [u.id, u]));
    const visitDay = (v: VisitRow) => new Date((v.checkInAt ?? v.startsAt).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const rows = days.map((d) => ({
      user: byUser.get(d.userId) ?? null,
      ...presentDay(d),
      visits: visits.filter((v) => v.ownerId === d.userId && visitDay(v) === ymd(d.day)).map(presentVisit),
    }));
    // Visits on days that were never started still show, so nothing goes missing.
    const started = new Set(days.map((d) => `${d.userId}|${ymd(d.day)}`));
    const loose = visits.filter((v) => !started.has(`${v.ownerId}|${visitDay(v)}`)).map((v) => ({ user: byUser.get(v.ownerId) ?? null, day: visitDay(v), visit: presentVisit(v) }));
    const summary = users.map((u) => {
      const mine = visits.filter((v) => v.ownerId === u.id);
      const myDays = days.filter((d) => d.userId === u.id);
      return {
        user: u, days: myDays.length, visits: mine.length, checkedIn: mine.filter((v) => v.checkInAt).length, onSite: mine.filter((v) => v.onSite).length,
        offSite: mine.filter((v) => v.onSite === false).length,
        km: myDays.reduce((s, d) => s + Number(d.manualKm ?? d.routeKm ?? 0), 0).toFixed(2),
      };
    }).filter((s) => s.days || s.visits);
    return { from, to, days: rows, unstartedVisits: loose, summary };
  }
}

const ConsentBody = z.object({ agree: z.boolean() }).strict();

@Controller()
export class FieldworkController {
  constructor(private readonly svc: FieldworkService) {}

  @Post('field/consent')
  @HttpCode(200)
  consent(@Body(new ZodPipe(ConsentBody)) body: z.infer<typeof ConsentBody>) {
    return this.svc.consent(body.agree);
  }

  @Get('field/today')
  today() {
    return this.svc.today();
  }

  @Post('field/day/start')
  start(@Body(new ZodPipe(StartDayBody)) body: z.infer<typeof StartDayBody>) {
    return this.svc.startDay(body);
  }

  @Post('field/day/end')
  @HttpCode(200)
  end(@Body(new ZodPipe(EndDayBody)) body: z.infer<typeof EndDayBody>) {
    return this.svc.endDay(body);
  }

  @Patch('field/days/:id')
  patchDay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DayPatch)) body: z.infer<typeof DayPatch>) {
    return this.svc.patchDay(id, body);
  }

  @Post('meetings/:id/check-in')
  @HttpCode(200)
  checkIn(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CheckInBody)) body: z.infer<typeof CheckInBody>) {
    return this.svc.checkIn(id, body);
  }

  @Post('meetings/:id/check-out')
  @HttpCode(200)
  checkOut(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CheckOutBody)) body: z.infer<typeof CheckOutBody>) {
    return this.svc.checkOut(id, body);
  }

  @Get('reports/field-visits')
  report(@Query(new ZodPipe(VisitQuery)) q: z.infer<typeof VisitQuery>) {
    return this.svc.report(q);
  }
}
