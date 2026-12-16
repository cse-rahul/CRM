/**
 * Calendar dates without time or time zone: 'YYYY-MM-DD'.
 * All arithmetic runs on UTC day numbers, so no DST or local clock can shift a day.
 */
export type LocalDate = string;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

export function parseDate(date: LocalDate): Ymd {
  const match = ISO.exec(date);
  if (!match) throw new RangeError(`Expected YYYY-MM-DD, got "${date}"`);
  const ymd = { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  if (ymd.m < 1 || ymd.m > 12 || ymd.d < 1 || ymd.d > daysInMonth(ymd.y, ymd.m)) {
    throw new RangeError(`Not a calendar date: "${date}"`);
  }
  return ymd;
}

export function formatDate({ y, m, d }: Ymd): LocalDate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

function dayNumber(date: LocalDate): number {
  const { y, m, d } = parseDate(date);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const t = new Date((dayNumber(date) + days) * MS_PER_DAY);
  return formatDate({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
}

/** Days from `from` (included) to `to` (excluded). Negative when `to` is earlier. */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  return dayNumber(to) - dayNumber(from);
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return Math.sign(daysBetween(b, a));
}

function isLastDayOfMonth({ y, m, d }: Ymd): boolean {
  return d === daysInMonth(y, m);
}

/**
 * Add calendar months, clamping to the month's last day.
 * anchorDay keeps a billing anchor across short months: 31 Jan + 1 month = 29 Feb 2028,
 * and with anchorDay 31, 29 Feb 2028 + 1 month = 31 Mar 2028.
 */
export function addMonths(date: LocalDate, months: number, anchorDay?: number): LocalDate {
  const { y, m, d } = parseDate(date);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return formatDate({ y: ny, m: nm, d: Math.min(anchorDay ?? d, daysInMonth(ny, nm)) });
}

/**
 * Whole months from `start` to `endExclusive`, or null if the span is not a whole number of months.
 * A span from one month-end to another month-end counts as whole (29 Feb → 31 Mar is 1 month).
 */
export function wholeMonthsBetween(start: LocalDate, endExclusive: LocalDate): number | null {
  const a = parseDate(start);
  const b = parseDate(endExclusive);
  const months = (b.y - a.y) * 12 + (b.m - a.m);
  if (months <= 0) return null;
  if (addMonths(start, months) === endExclusive) return months;
  if (isLastDayOfMonth(a) && isLastDayOfMonth(b)) return months;
  return null;
}

/**
 * 30/360 day count (European convention, with the last day of February treated as day 30):
 * every month counts 30 days.
 */
export function days360(from: LocalDate, to: LocalDate): number {
  const a = parseDate(from);
  const b = parseDate(to);
  const d1 = a.d === 31 || (a.m === 2 && isLastDayOfMonth(a)) ? 30 : a.d;
  const d2 = b.d === 31 || (b.m === 2 && isLastDayOfMonth(b)) ? 30 : b.d;
  return (b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1);
}
