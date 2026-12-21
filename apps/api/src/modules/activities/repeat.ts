import type { Tx } from '../../core/database/database.service';
import { REMINDER_OFFSETS } from '../defs';

/** India has no daylight saving, so IST wall-clock time is UTC + 5:30 all year. */
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

export type Repeat = 'Never' | 'Daily' | 'Weekly' | 'Monthly' | 'Yearly';

/**
 * One step of a repeat on a calendar date held as UTC midnight (a @db.Date). Monthly and yearly keep the day of the
 * month and fall back to the month's last day when it has no such day (31 Jan → 28 Feb).
 */
export function stepDate(first: Date, repeat: Repeat, n: number): Date {
  if (repeat === 'Daily') return new Date(first.getTime() + n * DAY_MS);
  if (repeat === 'Weekly') return new Date(first.getTime() + 7 * n * DAY_MS);
  const months = repeat === 'Monthly' ? n : 12 * n;
  const y = first.getUTCFullYear(), m = first.getUTCMonth() + months, d = first.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last)));
}

/** The same step on a moment in time, taken on the IST calendar so a 10:00 IST meeting stays at 10:00 IST. */
export function stepMoment(first: Date, repeat: Repeat, n: number): Date {
  const local = first.getTime() + IST_MS;
  const day = Math.floor(local / DAY_MS) * DAY_MS;
  return new Date(stepDate(new Date(day), repeat, n).getTime() + (local - day) - IST_MS);
}

/** Today's date in IST as UTC midnight, comparable with @db.Date values. */
export function istToday(now = new Date()): Date {
  return new Date(Math.floor((now.getTime() + IST_MS) / DAY_MS) * DAY_MS);
}

/** The IST calendar date of a moment, as UTC midnight. */
export const istDate = (d: Date): Date => istToday(d);

/** When a meeting or call reminds, from its reminder choice and start; null for none. */
export function reminderFor(reminder: unknown, startsAt: unknown): Date | null {
  const minutes = typeof reminder === 'string' ? REMINDER_OFFSETS[reminder] : null;
  if (minutes == null || !(startsAt instanceof Date)) return null;
  return new Date(startsAt.getTime() - minutes * 60_000);
}

/**
 * The first occurrence after this one that is still ahead: a repeat that went unnoticed for a while (a daily task
 * overdue for a week) makes one new occurrence, not one per missed day. Null when the series has ended.
 */
export function nextAfter<T extends Date>(first: T, repeat: Repeat, step: (d: Date, r: Repeat, n: number) => Date,
  isAhead: (d: Date) => boolean, until: Date | null, dateOf: (d: Date) => Date = (d) => d): Date | null {
  if (repeat === 'Never') return null;
  for (let n = 1; n <= 5000; n++) {
    const next = step(first, repeat, n);
    if (until && dateOf(next).getTime() > until.getTime()) return null;
    if (isAhead(next)) return next;
  }
  return null;
}

/** Fields every activity copies into its next occurrence. */
const LINKS = ['leadId', 'contactId', 'accountId', 'dealId', 'quoteId', 'salesOrderId', 'invoiceId', 'purchaseOrderId', 'vendorId'] as const;
const pick = (row: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, row[k]]));

export type RepeatModule = 'TASK' | 'MEETING' | 'CALL';

/**
 * Make the next occurrence of a repeating task, meeting or call and mark this one as repeated, so it is never
 * repeated twice. The caller has already claimed the row (repeatedAt set) when two writers could race.
 * Returns the new record's id, or null when the series has ended.
 */
export async function makeNextOccurrence(tx: Tx, module: RepeatModule, id: string, now = new Date()): Promise<string | null> {
  if (module === 'TASK') {
    const t = await tx.task.findUnique({ where: { id } });
    if (!t || t.deletedAt || t.repeat === 'Never') return null;
    const today = istToday(now);
    const base = t.dueDate ?? today;
    const due = nextAfter(base, t.repeat as Repeat, stepDate, (d) => d.getTime() >= today.getTime(), t.repeatUntil);
    if (!due) return null;
    const created = await tx.task.create({
      data: {
        ...(pick(t, ['tenantId', 'subject', 'priority', 'description', 'ownerId', 'repeat', 'repeatUntil', ...LINKS]) as object),
        status: 'Not Started',
        dueDate: due,
        reminderAt: t.reminderAt ? new Date(t.reminderAt.getTime() + (due.getTime() - base.getTime())) : null,
        customFields: t.customFields ?? {},
        createdBy: t.createdBy,
      } as never,
      select: { id: true },
    });
    return created.id;
  }

  const delegate = (module === 'MEETING' ? tx.meeting : tx.call) as unknown as {
    findUnique(a: unknown): Promise<Record<string, unknown> | null>;
    create(a: unknown): Promise<{ id: string }>;
  };
  const row = await delegate.findUnique({ where: { id } });
  if (!row || row.deletedAt || row.repeat === 'Never') return null;
  const starts = row.startsAt as Date;
  const at = nextAfter(starts, row.repeat as Repeat, stepMoment, (d) => d.getTime() > now.getTime(), row.repeatUntil as Date | null, istDate);
  if (!at) return null;
  const common = {
    ...pick(row, ['tenantId', 'ownerId', 'description', 'reminder', 'repeat', 'repeatUntil', 'customFields', 'createdBy', ...LINKS]),
    startsAt: at,
    reminderAt: reminderFor(row.reminder, at),
  };
  if (module === 'MEETING') {
    const ends = row.endsAt as Date;
    const created = await delegate.create({
      data: { ...common, ...pick(row, ['title', 'location', 'allDay']), status: 'Planned', endsAt: new Date(at.getTime() + (ends.getTime() - starts.getTime())) },
      select: { id: true },
    });
    const people = await tx.meetingParticipant.findMany({ where: { meetingId: id } });
    if (people.length) {
      await tx.meetingParticipant.createMany({ data: people.map((p) => ({ tenantId: p.tenantId, meetingId: created.id, kind: p.kind, refId: p.refId })) });
    }
    const shares = await tx.recordShare.findMany({ where: { module: 'MEETING', recordId: id } });
    if (shares.length) {
      await tx.recordShare.createMany({
        data: shares.map((s) => ({ tenantId: s.tenantId, module: 'MEETING', recordId: created.id, userId: s.userId, access: s.access, createdBy: s.createdBy })),
        skipDuplicates: true,
      });
    }
    return created.id;
  }
  const created = await delegate.create({
    data: { ...common, ...pick(row, ['subject', 'callType', 'purpose']), status: 'Scheduled' },
    select: { id: true },
  });
  return created.id;
}
