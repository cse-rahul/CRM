/**
 * Relative date filters ("today", "this month", "last 30 days"), worked out when the list is read, in India time,
 * so a saved view keeps meaning "this week" next week too. Ranges are calendar days [from, to), as YYYY-MM-DD.
 */
export const PERIODS = [
  'today', 'yesterday', 'tomorrow',
  'thisWeek', 'lastWeek', 'nextWeek',
  'thisMonth', 'lastMonth', 'nextMonth',
  'thisQuarter', 'lastQuarter', 'nextQuarter',
  'thisYear', 'lastYear',
  'thisFinancialYear', 'lastFinancialYear',
] as const;
export type Period = (typeof PERIODS)[number];

export interface DayRange { from: string; to: string }

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

export const istToday = (now = new Date()) => new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);

export function isIsoDay(v: unknown): v is string {
  return typeof v === 'string' && ISO_DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
}

export function periodRange(p: Period, now = new Date()): DayRange {
  const today = istToday(now);
  const t = new Date(`${today}T00:00:00Z`);
  const y = t.getUTCFullYear(), m = t.getUTCMonth();
  const monday = addDays(today, -((t.getUTCDay() + 6) % 7)); // weeks start on Monday
  const q = Math.floor(m / 3) * 3;
  const fy = m >= 3 ? y : y - 1; // April to March
  switch (p) {
    case 'today': return { from: today, to: addDays(today, 1) };
    case 'yesterday': return { from: addDays(today, -1), to: today };
    case 'tomorrow': return { from: addDays(today, 1), to: addDays(today, 2) };
    case 'thisWeek': return { from: monday, to: addDays(monday, 7) };
    case 'lastWeek': return { from: addDays(monday, -7), to: monday };
    case 'nextWeek': return { from: addDays(monday, 7), to: addDays(monday, 14) };
    case 'thisMonth': return { from: day(y, m, 1), to: day(y, m + 1, 1) };
    case 'lastMonth': return { from: day(y, m - 1, 1), to: day(y, m, 1) };
    case 'nextMonth': return { from: day(y, m + 1, 1), to: day(y, m + 2, 1) };
    case 'thisQuarter': return { from: day(y, q, 1), to: day(y, q + 3, 1) };
    case 'lastQuarter': return { from: day(y, q - 3, 1), to: day(y, q, 1) };
    case 'nextQuarter': return { from: day(y, q + 3, 1), to: day(y, q + 6, 1) };
    case 'thisYear': return { from: day(y, 0, 1), to: day(y + 1, 0, 1) };
    case 'lastYear': return { from: day(y - 1, 0, 1), to: day(y, 0, 1) };
    case 'thisFinancialYear': return { from: day(fy, 3, 1), to: day(fy + 1, 3, 1) };
    case 'lastFinancialYear': return { from: day(fy - 1, 3, 1), to: day(fy, 3, 1) };
  }
}

/** The last n days up to and including today; the next n days from today. */
export const lastDays = (n: number, now = new Date()): DayRange => ({ from: addDays(istToday(now), 1 - n), to: addDays(istToday(now), 1) });
export const nextDays = (n: number, now = new Date()): DayRange => ({ from: istToday(now), to: addDays(istToday(now), n) });
export const between = (from: string, to: string): DayRange => ({ from, to: addDays(to, 1) });
export const onDay = (d: string): DayRange => ({ from: d, to: addDays(d, 1) });
export const nextDay = (d: string) => addDays(d, 1);

/** Start of an India-time calendar day as an instant (for date-time fields). */
export const istStart = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - IST_MS);
