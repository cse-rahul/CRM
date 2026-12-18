import { addDays, addMonths, compareDates, daysBetween, parseDate, type LocalDate } from './dates.js';

export type BillingCycle = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL';

/** Months in one billing period of each cycle. */
export const CYCLE_MONTHS: Readonly<Record<BillingCycle, number>> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };

export interface ProrateInput {
  /** Price per user per billing cycle, in integer paise. */
  unitPricePaise: number;
  /** Users being added (a whole number, at least 1). */
  seats: number;
  cycle: BillingCycle;
  /** First and last day of the subscription term (inclusive), as 'YYYY-MM-DD'. */
  termStart: LocalDate;
  termEnd: LocalDate;
  /** First day the added users are billed for. */
  effectiveDate: LocalDate;
}

export interface ProrateResult {
  /** The billing period that contains the effective date (anchored on the term start's day of month). */
  periodStart: LocalDate;
  periodEnd: LocalDate;
  /** Calendar days from the effective date to the period end, both included. */
  remainingDays: number;
  /** Days in a full billing period: 365 or 366 for annual, 181 to 184 half-yearly, 89 to 92 quarterly, 28 to 31 monthly. */
  cycleDays: number;
  /** round(unitPricePaise × remainingDays / cycleDays), half up. */
  perUserPaise: number;
  /** perUserPaise × seats: rounded per user first, then multiplied. */
  subtotalPaise: number;
}

export type ProrateErrorCode = 'INVALID_DATE' | 'INVALID_TERM' | 'INVALID_PRICE' | 'INVALID_SEATS' | 'BEFORE_TERM_START' | 'AFTER_TERM_END';

export class ProrateError extends Error {
  constructor(readonly code: ProrateErrorCode, message: string) {
    super(message);
    this.name = 'ProrateError';
  }
}

function checkDate(name: string, value: LocalDate): void {
  try {
    parseDate(value);
  } catch {
    throw new ProrateError('INVALID_DATE', `${name} must be a date like 2026-12-18`);
  }
}

/** Half-up integer division for non-negative integers, without going through floating point fractions. */
function divRound(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/**
 * Price users added part-way through a billing period, co-terminous with the subscription.
 *
 * The charge runs from the effective date to the end of the billing period that contains it; later
 * periods bill the new seat count at the full price. With a one-year annual term the period is the term,
 * so remainingDays = termEnd − effectiveDate + 1 and cycleDays = 365 (366 when it spans 29 February).
 *
 * Everything is integer paise: perUser = round(unitPrice × remainingDays / cycleDays), then × seats.
 */
export function prorate(input: ProrateInput): ProrateResult {
  const { unitPricePaise, seats, cycle, termStart, termEnd, effectiveDate } = input;
  checkDate('termStart', termStart);
  checkDate('termEnd', termEnd);
  checkDate('effectiveDate', effectiveDate);
  if (!Object.hasOwn(CYCLE_MONTHS, cycle)) throw new ProrateError('INVALID_TERM', 'The billing cycle must be MONTHLY, QUARTERLY, HALF_YEARLY or ANNUAL');
  if (compareDates(termEnd, termStart) < 0) throw new ProrateError('INVALID_TERM', 'The term must end on or after its start');
  if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0) throw new ProrateError('INVALID_PRICE', 'The unit price must be whole paise, not negative');
  if (!Number.isSafeInteger(seats) || seats < 1) throw new ProrateError('INVALID_SEATS', 'Add at least one whole user');
  if (compareDates(effectiveDate, termStart) < 0) throw new ProrateError('BEFORE_TERM_START', `The effective date is before the term starts (${termStart})`);
  if (compareDates(effectiveDate, termEnd) > 0) throw new ProrateError('AFTER_TERM_END', `The effective date is after the term ends (${termEnd})`);

  const months = CYCLE_MONTHS[cycle];
  const anchor = parseDate(termStart).d;
  let k = 0;
  let periodStart = termStart;
  let nextStart = addMonths(termStart, months, anchor);
  while (compareDates(nextStart, effectiveDate) <= 0) {
    k += 1;
    periodStart = nextStart;
    nextStart = addMonths(termStart, (k + 1) * months, anchor);
  }
  const naturalEnd = addDays(nextStart, -1);
  const periodEnd = compareDates(naturalEnd, termEnd) > 0 ? termEnd : naturalEnd;
  const cycleDays = daysBetween(periodStart, nextStart);
  const remainingDays = daysBetween(effectiveDate, periodEnd) + 1;
  const perUserPaise = divRound(unitPricePaise * remainingDays, cycleDays);
  const subtotalPaise = perUserPaise * seats;
  if (!Number.isSafeInteger(unitPricePaise * remainingDays * 2) || !Number.isSafeInteger(subtotalPaise)) {
    throw new ProrateError('INVALID_PRICE', 'The amount is too large');
  }
  return { periodStart, periodEnd, remainingDays, cycleDays, perUserPaise, subtotalPaise };
}

/** Rupees as a 2-decimal string ('12000.00') to integer paise; refuses anything finer than paise. */
export function toPaise(rupees: string): number {
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(rupees.trim());
  if (!m) throw new ProrateError('INVALID_PRICE', `Not an amount in rupees: ${rupees}`);
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** Integer paise to a 2-decimal rupee string. */
export function fromPaise(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
