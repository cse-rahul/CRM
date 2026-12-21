import type { RecordRow } from '@/lib/types';

/** India has no daylight saving: IST is UTC + 5:30 all year. Calendar days are IST days. */
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

export type Kind = 'MEETING' | 'CALL' | 'TASK';
export type Repeat = 'Never' | 'Daily' | 'Weekly' | 'Monthly' | 'Yearly';

/** A day as 'YYYY-MM-DD' (IST). */
export const dayKey = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
/** Midnight IST that starts a day key, as an instant. */
export const dayStart = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) - IST_MS);
export const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** Minutes since IST midnight. */
export const minuteOfDay = (d: Date) => Math.floor(((d.getTime() + IST_MS) % DAY_MS) / 60_000);
/** Monday = 0 … Sunday = 6. */
const weekday = (key: string) => (new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7;
export const weekStart = (key: string) => addDays(key, -weekday(key));

/** The 6 weeks (42 days) a month view shows, Monday first. */
export function monthGrid(anchor: string): string[] {
  const first = `${anchor.slice(0, 7)}-01`;
  const start = weekStart(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
export const weekDays = (anchor: string) => Array.from({ length: 7 }, (_, i) => addDays(weekStart(anchor), i));
export function shiftMonth(anchor: string, n: number): string {
  const [y, m] = anchor.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** One step of a repeat on a day (monthly and yearly fall back to the month's last day). Same rules as the server. */
export function stepDay(key: string, repeat: Repeat, n: number): string {
  if (repeat === 'Daily') return addDays(key, n);
  if (repeat === 'Weekly') return addDays(key, 7 * n);
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const month = m - 1 + (repeat === 'Monthly' ? n : 12 * n);
  const last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, month, Math.min(d, last))).toISOString().slice(0, 10);
}

export interface CalItem {
  key: string;
  kind: Kind;
  id: string;
  title: string;
  /** The IST day it is on. */
  day: string;
  /** Start and end instants; null for tasks and all-day meetings (they sit in the day's all-day row). */
  start: Date | null;
  end: Date | null;
  done: boolean;
  overdue: boolean;
  /** A future occurrence of a repeating activity, not yet a record. */
  projected: boolean;
  row: RecordRow;
}

const isDone = (kind: Kind, row: RecordRow) =>
  kind === 'TASK' ? row.status === 'Completed' : kind === 'MEETING' ? row.status !== 'Planned' : row.status !== 'Scheduled';

/** Calendar entries of a record (and, for the latest of a repeating series, its future occurrences up to `to`). */
export function itemsOf(kind: Kind, row: RecordRow, from: string, to: string, today: string): CalItem[] {
  const title = String((kind === 'MEETING' ? row.title : row.subject) ?? '');
  const done = isDone(kind, row);
  const out: CalItem[] = [];
  const push = (day: string, start: Date | null, end: Date | null, projected: boolean) => {
    if (day < from || day > to) return;
    out.push({
      key: `${kind}:${row.id}:${projected ? day : ''}`, kind, id: row.id, title, day, start, end, projected, row,
      done: projected ? false : done,
      overdue: !projected && kind === 'TASK' && !done && day < today,
    });
  };
  if (kind === 'TASK') {
    if (typeof row.dueDate !== 'string') return out;
    push(row.dueDate, null, null, false);
  } else {
    if (typeof row.startsAt !== 'string') return out;
    const start = new Date(row.startsAt);
    const allDay = kind === 'MEETING' && !!row.allDay;
    const end = kind === 'MEETING' ? new Date(String(row.endsAt)) : new Date(start.getTime() + Math.max(15, Number(row.durationMinutes ?? 30)) * 60_000);
    push(dayKey(start), allDay ? null : start, allDay ? null : end, false);
  }

  // The newest record of a repeating series stands for the occurrences after it (the server makes each one in turn).
  const repeat = (row.repeat as Repeat | undefined) ?? 'Never';
  if (repeat === 'Never' || row.repeatedAt) return out;
  const until = typeof row.repeatUntil === 'string' ? row.repeatUntil : null;
  const baseDay = kind === 'TASK' ? String(row.dueDate) : dayKey(new Date(String(row.startsAt)));
  const minute = kind === 'TASK' ? 0 : minuteOfDay(new Date(String(row.startsAt)));
  const length = out[0]?.start && out[0].end ? out[0].end.getTime() - out[0].start.getTime() : 0;
  for (let n = 1; n < 400; n++) {
    const day = stepDay(baseDay, repeat, n);
    if (day > to || (until && day > until)) break;
    if (day < from) continue;
    if (kind === 'TASK' || (kind === 'MEETING' && row.allDay)) push(day, null, null, true);
    else {
      const start = new Date(dayStart(day).getTime() + minute * 60_000);
      push(day, start, new Date(start.getTime() + length), true);
    }
  }
  return out;
}

/** Side-by-side columns for overlapping timed items of one day: each gets a lane and the lane count of its cluster. */
export function layoutDay(items: CalItem[]): Map<string, { lane: number; lanes: number }> {
  const timed = items.filter((i) => i.start && i.end).sort((a, b) => a.start!.getTime() - b.start!.getTime() || b.end!.getTime() - a.end!.getTime());
  const out = new Map<string, { lane: number; lanes: number }>();
  let cluster: CalItem[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = 0;
  const close = () => { for (const i of cluster) out.get(i.key)!.lanes = laneEnds.length; cluster = []; laneEnds = []; };
  for (const i of timed) {
    const s = i.start!.getTime();
    const e = Math.max(i.end!.getTime(), s + 15 * 60_000);
    if (cluster.length && s >= clusterEnd) close();
    let lane = laneEnds.findIndex((end) => end <= s);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(e); } else laneEnds[lane] = e;
    out.set(i.key, { lane, lanes: 1 });
    cluster.push(i);
    clusterEnd = Math.max(clusterEnd, e);
  }
  close();
  return out;
}
