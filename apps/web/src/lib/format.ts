import { formatINR } from '@crm/money';
import { GST_STATES } from '@crm/gst';

const IST = 'Asia/Kolkata';

/** '₹1,23,456.00'. Amounts arrive as decimal strings and are never turned into floats on the way. */
export function inr(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return formatINR(value);
}

const dateTime = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dateOnly = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' });
const dateOnlyUtc = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });

/** Timestamps are UTC from the API; people read them in IST. */
export function formatDateTime(iso: string | null | undefined): string {
  return iso ? dateTime.format(new Date(iso)) : '—';
}

export function formatDate(iso: string | null | undefined): string {
  return iso ? dateOnly.format(new Date(iso)) : '—';
}

/** A calendar date ('2027-03-31') has no time zone; format it as is. */
export function formatCalendarDate(ymd: string | null | undefined): string {
  return ymd ? dateOnlyUtc.format(new Date(`${ymd}T00:00:00Z`)) : '—';
}

const relative = new Intl.RelativeTimeFormat('en-IN', { numeric: 'auto' });

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return 'just now';
}

export function stateName(code: string | null | undefined): string {
  if (!code) return '—';
  return GST_STATES[code]?.name ?? code;
}

export const STATE_OPTIONS = Object.entries(GST_STATES)
  .map(([code, s]) => ({ code, name: s.name }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** Short Indian-style amount for tiles and chart labels: ₹950, ₹12.5K, ₹4.2L, ₹1.3Cr. */
export function inrCompact(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2).replace(/\.?0+$/, ''));
  if (abs >= 1e7) return `${sign}₹${fmt(abs / 1e7)}Cr`;
  if (abs >= 1e5) return `${sign}₹${fmt(abs / 1e5)}L`;
  if (abs >= 1e3) return `${sign}₹${fmt(abs / 1e3)}K`;
  return `${sign}₹${abs.toFixed(0)}`;
}

/** A unit name to show after a quantity ("5 Nos"); a bare number (an old "1") is not a unit and shows nothing. */
export function unitName(unit: string | null | undefined): string {
  const u = unit?.trim() ?? '';
  return !u || /^[\d.,]+$/.test(u) ? '' : u;
}
