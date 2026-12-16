/**
 * Financial year (April to March) and GST document number formats.
 *
 * GST rules: at most 16 characters, only letters, digits, '/' and '-', unique per financial year.
 * Tokens: {ENTITY} entity code, {FY} '2026-27', {FYC} '2627', {YYYY} start year, {SEQ:n} zero-padded sequence.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface FinancialYear {
  /** Calendar year in which the FY starts: 2026 for FY 2026-27. */
  startYear: number;
  /** '2026-27' */
  label: string;
  /** '2627' */
  compact: string;
  /** '2026-04-01' */
  startDate: string;
  /** '2027-03-31' */
  endDate: string;
}

export function financialYearOf(isoDate: string): FinancialYear {
  const m = ISO_DATE.exec(isoDate);
  if (!m) throw new RangeError(`Expected YYYY-MM-DD, got "${isoDate}"`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  return financialYear(month >= 4 ? year : year - 1);
}

export function financialYear(startYear: number): FinancialYear {
  const a = String(startYear % 100).padStart(2, '0');
  const b = String((startYear + 1) % 100).padStart(2, '0');
  return {
    startYear,
    label: `${startYear}-${b}`,
    compact: `${a}${b}`,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}

export const MAX_DOCUMENT_NUMBER_LENGTH = 16;
export const MIN_DOCUMENTS_PER_YEAR = 9999;
export const DEFAULT_INVOICE_FORMAT = 'INV{ENTITY}/{FYC}/{SEQ:5}';

const TOKEN = /\{(ENTITY|FY|FYC|YYYY|SEQ:(\d+))\}/g;
const ALLOWED = /^[A-Za-z0-9/-]+$/;

export interface NumberTokens {
  entityCode: string;
  fy: FinancialYear;
  seq: number;
}

export function renderDocumentNumber(format: string, t: NumberTokens): string {
  return format.replace(TOKEN, (_m, name: string, width?: string) => {
    if (width !== undefined) return String(t.seq).padStart(Number(width), '0');
    if (name === 'ENTITY') return t.entityCode;
    if (name === 'FY') return t.fy.label;
    if (name === 'FYC') return t.fy.compact;
    return String(t.fy.startYear);
  });
}

export type FormatCheck = { valid: true; capacity: number; sample: string } | { valid: false; errors: string[] };

/**
 * Validate a series format for an entity code. Checks the longest number the format can produce
 * (the last sequence of the year), so a format that fits today but overflows later is refused.
 */
export function validateSeriesFormat(format: string, entityCode: string): FormatCheck {
  const errors: string[] = [];
  const seqTokens = [...format.matchAll(/\{SEQ:(\d+)\}/g)];
  if (seqTokens.length !== 1) {
    errors.push('Format must contain exactly one {SEQ:n} token');
    return { valid: false, errors };
  }
  const width = Number(seqTokens[0]![1]);
  const capacity = 10 ** width - 1;
  if (capacity < MIN_DOCUMENTS_PER_YEAR) {
    errors.push(`Sequence width ${width} allows only ${capacity} documents a year; at least ${MIN_DOCUMENTS_PER_YEAR} are needed`);
  }
  const leftover = format.replace(TOKEN, '');
  if (/[{}]/.test(leftover)) errors.push('Unknown token in format');
  const fy = financialYear(2026);
  const longest = renderDocumentNumber(format, { entityCode, fy, seq: capacity });
  if (!ALLOWED.test(longest)) errors.push("Only letters, digits, '/' and '-' are allowed");
  if (longest.length > MAX_DOCUMENT_NUMBER_LENGTH) {
    errors.push(`Numbers can reach ${longest.length} characters ("${longest}"); GST allows at most ${MAX_DOCUMENT_NUMBER_LENGTH}`);
  }
  if (errors.length) return { valid: false, errors };
  return { valid: true, capacity, sample: renderDocumentNumber(format, { entityCode, fy, seq: 1 }) };
}
