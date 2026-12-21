import { GST_STATES } from '@crm/gst';

/**
 * Spreadsheet cells → API values. Each parser returns the value the record API takes, or an error a person can
 * act on ("Use a date like 31/03/2027"). Pure functions, so every format is covered by unit tests.
 */

export type Parsed<T> = { value: T } | { error: string };
export const ok = <T>(value: T): Parsed<T> => ({ value });
export const fail = (error: string): Parsed<never> => ({ error });
export const isError = <T>(p: Parsed<T>): p is { error: string } => 'error' in p;

/** How to read 03/04/2027: day first (India, UK), month first (US), or year first. ISO (2027-04-03) always works. */
export type DateOrder = 'DMY' | 'MDY' | 'YMD';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

const fullYear = (y: number) => (y < 100 ? (y < 70 ? 2000 + y : 1900 + y) : y);
const monthOf = (s: string) => {
  const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase());
  return i < 0 ? null : i + 1;
};

const dateHint = (order: DateOrder) => (order === 'MDY' ? '03/31/2027' : order === 'YMD' ? '2027/03/31' : '31/03/2027');

/** Splits a date cell into a calendar date and whatever follows (a time). */
function splitDate(raw: string, order: DateOrder): { date: string | null; rest: string } {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](.*))?$/.exec(s);
  if (m) return { date: isoDate(+m[1]!, +m[2]!, +m[3]!), rest: m[4] ?? '' };
  // Excel serial day numbers (45567 = 2024-10-03), when a column of dates was saved as numbers.
  m = /^(\d{5})(?:\.\d+)?$/.exec(s);
  if (m && +m[1]! > 20000 && +m[1]! < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + +m[1]! * 86_400_000);
    return { date: dt.toISOString().slice(0, 10), rest: '' };
  }
  m = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})(?:[ T,]+(.*))?$/.exec(s);
  if (m) {
    const [a, b, c] = [+m[1]!, +m[2]!, +m[3]!];
    const rest = m[4] ?? '';
    if (m[1]!.length === 4) return { date: isoDate(a, b, c), rest };
    if (order === 'MDY') return { date: isoDate(fullYear(c), a, b), rest };
    if (order === 'YMD') return { date: isoDate(fullYear(a), b, c), rest };
    return { date: isoDate(fullYear(c), b, a), rest };
  }
  // 05-Jan-2027, 5 Jan 2027, 05 January 27
  m = /^(\d{1,2})[\s\-/.]+([A-Za-z]{3,9})[\s\-/.,]+(\d{2,4})(?:[ T,]+(.*))?$/.exec(s);
  if (m && monthOf(m[2]!)) return { date: isoDate(fullYear(+m[3]!), monthOf(m[2]!)!, +m[1]!), rest: m[4] ?? '' };
  // Jan 5, 2027
  m = /^([A-Za-z]{3,9})[\s.]+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:[ T,]+(.*))?$/.exec(s);
  if (m && monthOf(m[1]!)) return { date: isoDate(+m[3]!, monthOf(m[1]!)!, +m[2]!), rest: m[4] ?? '' };
  return { date: null, rest: '' };
}

export function parseDate(raw: string, order: DateOrder): Parsed<string> {
  const { date, rest } = splitDate(raw, order);
  if (!date) return fail(`"${raw}" is not a date. Use a date like ${dateHint(order)} or 2027-03-31`);
  if (rest && !/^0{1,2}:00(:00(\.0+)?)?\s*(Z|[ap]\.?m\.?)?$/i.test(rest.trim())) {
    return fail(`"${raw}" has a time; this field takes a date only`);
  }
  return ok(date);
}

/** A date and time. Without a zone it is read as Indian time (+05:30). */
export function parseDateTime(raw: string, order: DateOrder): Parsed<string> {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s))) {
    return ok(new Date(s).toISOString());
  }
  const { date, rest } = splitDate(s, order);
  if (!date) return fail(`"${raw}" is not a date and time. Use something like ${dateHint(order)} 14:30`);
  let hh = 0;
  let mm = 0;
  let ss = 0;
  if (rest.trim()) {
    const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap])?\.?m?\.?$/i.exec(rest.trim());
    if (!t) return fail(`"${raw}": use a time like 14:30 or 2:30 PM`);
    hh = +t[1]!;
    mm = +t[2]!;
    ss = t[3] ? +t[3] : 0;
    const ap = t[4]?.toLowerCase();
    if (ap) {
      if (hh < 1 || hh > 12) return fail(`"${raw}": with AM/PM the hour is 1 to 12`);
      if (ap === 'p' && hh !== 12) hh += 12;
      if (ap === 'a' && hh === 12) hh = 0;
    }
    if (hh > 23 || mm > 59 || ss > 59) return fail(`"${raw}" is not a real time`);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return ok(new Date(`${date}T${pad(hh)}:${pad(mm)}:${pad(ss)}+05:30`).toISOString());
}

/**
 * A number as people type it in spreadsheets: ₹1,25,000.50, Rs. 500, 18%, 1.2E+05, (500) for a negative.
 * Returns a plain decimal string (no grouping); `negative` allows a minus.
 */
export function parseNumber(raw: string, opts: { negative?: boolean; maxScale?: number } = {}): Parsed<string> {
  let s = raw.trim().replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/\s*(₹|inr|%)$/i, '').replace(/[,\s\u00a0]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (/^\d+(\.\d+)?e[+-]?\d+$/i.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return fail(`"${raw}" is not a number`);
    s = n.toFixed(opts.maxScale ?? 2).replace(/\.?0+$/, '');
  }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return fail(`"${raw}" is not a number`);
  if (s.startsWith('.')) s = `0${s}`;
  if (s.endsWith('.')) s = s.slice(0, -1);
  if (opts.maxScale !== undefined) {
    const [int, frac = ''] = s.split('.');
    if (frac.length > opts.maxScale) {
      if (/[1-9]/.test(frac.slice(opts.maxScale))) return fail(`"${raw}" has more than ${opts.maxScale} decimal places`);
      s = opts.maxScale ? `${int}.${frac.slice(0, opts.maxScale)}` : int!;
    }
  }
  s = s.replace(/^0+(?=\d)/, '');
  if (neg && !/^0(\.0*)?$/.test(s)) {
    if (!opts.negative) return fail(`"${raw}" cannot be negative`);
    s = `-${s}`;
  }
  return ok(s);
}

export function parseInteger(raw: string): Parsed<number> {
  const p = parseNumber(raw, { maxScale: 0 });
  if (isError(p)) return /decimal/.test(p.error) ? fail(`"${raw}" must be a whole number`) : p;
  const n = Number(p.value);
  return Number.isSafeInteger(n) ? ok(n) : fail(`"${raw}" is too large`);
}

const TRUE = new Set(['yes', 'y', 'true', 't', '1', 'checked', 'on', 'हाँ']);
const FALSE = new Set(['no', 'n', 'false', 'f', '0', 'unchecked', 'off', 'नहीं']);

export function parseBoolean(raw: string): Parsed<boolean> {
  const s = raw.trim().toLowerCase();
  if (TRUE.has(s)) return ok(true);
  if (FALSE.has(s)) return ok(false);
  return fail(`"${raw}" is not Yes or No`);
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** A picklist value, matched ignoring case, spaces and punctuation; the stored spelling is returned. */
export function matchOption(raw: string, options: readonly string[], label: string): Parsed<string> {
  const s = raw.trim();
  const exact = options.find((o) => o === s) ?? options.find((o) => o.toLowerCase() === s.toLowerCase())
    ?? options.find((o) => squash(o) === squash(s));
  if (exact) return ok(exact);
  const list = options.length > 12 ? `${options.slice(0, 12).join(', ')}…` : options.join(', ');
  return fail(`${label}: "${s}" is not one of the values (${list})`);
}

/** Several picklist values in one cell, separated by ; or , or |. */
export function matchOptions(raw: string, options: readonly string[], label: string): Parsed<string[]> {
  const parts = raw.split(/[;|,]/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const m = matchOption(p, options, label);
    if (isError(m)) return m;
    if (!out.includes(m.value)) out.push(m.value);
  }
  return ok(out);
}

/** A GST state by its code (27 or 7), its name (Maharashtra) or the name without spaces. */
export function parseState(raw: string): Parsed<string> {
  const s = raw.trim();
  if (/^\d{1,2}$/.test(s)) {
    const code = s.padStart(2, '0');
    return code in GST_STATES ? ok(code) : fail(`"${s}" is not a GST state code`);
  }
  const m = /^(\d{2})\s*[-–:]\s*(.+)$/.exec(s); // "27 - Maharashtra"
  if (m && m[1]! in GST_STATES) return ok(m[1]!);
  const found = Object.entries(GST_STATES).find(([, st]) => squash(st.name) === squash(s));
  return found ? ok(found[0]) : fail(`"${s}" is not an Indian state or union territory`);
}

export const stateName = (code: string): string => GST_STATES[code]?.name ?? code;

/** Column names match fields ignoring case, spaces and punctuation: "E-mail" ↔ "email", "Account Name" ↔ "accountName". */
export const headerKey = squash;
