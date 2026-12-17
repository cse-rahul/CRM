import { addDays, addMonths, calculateProrata, compareDates, daysBetween, type LocalDate } from '@crm/prorata';
import { Decimal } from '@crm/money';

/** Months in one billing period. */
export const FREQUENCY_MONTHS: Record<string, number> = { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, Yearly: 12 };

export interface Schedule {
  termStart: LocalDate;
  termEnd: LocalDate;
  billingFrequency: string;
}

export interface Period {
  start: LocalDate;
  end: LocalDate;
  /** 0-based period number in the term. */
  index: number;
}

export function frequencyMonths(frequency: string): number {
  const m = FREQUENCY_MONTHS[frequency];
  if (!m) throw new RangeError(`Unknown billing frequency "${frequency}"`);
  return m;
}

/** Last day of a term of `months` months starting on `start`: 1 Apr 2026 + 12 → 31 Mar 2027. */
export function termEndFor(start: LocalDate, months: number): LocalDate {
  return addDays(addMonths(start, months, Number(start.slice(8, 10))), -1);
}

/** The k-th billing period: periods follow the start date's day of month and stop at the term end. */
export function periodAt(s: Schedule, index: number): Period | null {
  const m = frequencyMonths(s.billingFrequency);
  const anchor = Number(s.termStart.slice(8, 10));
  const start = addMonths(s.termStart, index * m, anchor);
  if (compareDates(start, s.termEnd) > 0) return null;
  const naturalEnd = addDays(addMonths(s.termStart, (index + 1) * m, anchor), -1);
  const end = compareDates(naturalEnd, s.termEnd) > 0 ? s.termEnd : naturalEnd;
  return { start, end, index };
}

/** The billing period that contains `date`, or null outside the term. */
export function periodContaining(s: Schedule, date: LocalDate): Period | null {
  if (compareDates(date, s.termStart) < 0 || compareDates(date, s.termEnd) > 0) return null;
  const m = frequencyMonths(s.billingFrequency);
  // Start from an estimate and walk; at most a couple of steps either way.
  let i = Math.max(0, Math.floor((daysBetween(s.termStart, date) / 30.44) / m) - 1);
  for (;;) {
    const p = periodAt(s, i);
    if (!p) return null;
    if (compareDates(date, p.end) <= 0) {
      if (compareDates(date, p.start) >= 0) return p;
      i -= 1;
    } else {
      i += 1;
    }
  }
}

/** Every billing period of the term, for the subscription's schedule view. */
export function allPeriods(s: Schedule): Period[] {
  const out: Period[] = [];
  for (let i = 0; i < 1000; i++) {
    const p = periodAt(s, i);
    if (!p) break;
    out.push(p);
  }
  return out;
}

export interface ProrataBreakdown {
  periodStart: LocalDate;
  periodEnd: LocalDate;
  serviceStart: LocalDate;
  /** Days billed: serviceStart to periodEnd, both included. */
  days: number;
  periodDays: number;
  /** days / periodDays, 10 dp. 1 for a whole period. */
  factor: string;
  /** Pre-discount amount for the line: unit price × quantity × factor, rounded half-up to paise. */
  amount: string;
}

/**
 * What a recurring line from serviceStart bills: the rest of its billing period, at the period price.
 * Uses the pro-rata engine (actual/actual), so add-ons co-terminate with the licence's current period
 * and the following periods bill the full new quantity.
 */
export function billLine(s: Schedule, serviceStart: LocalDate, unitPrice: string, quantity: string): ProrataBreakdown | null {
  const period = periodContaining(s, serviceStart);
  if (!period) return null;
  // A shortened last period still prices against a full billing period.
  const m = frequencyMonths(s.billingFrequency);
  const fullEnd = addDays(addMonths(period.start, m, Number(s.termStart.slice(8, 10))), -1);
  const r = calculateProrata({
    unitPrice: new Decimal(unitPrice),
    periodStart: period.start,
    periodEnd: fullEnd,
    effectiveDate: serviceStart,
    scenario: { kind: 'ADD', qty: new Decimal(quantity) },
    dayCount: 'ACTUAL',
    rounding: 'HALF_UP',
    minimumCharge: new Decimal(0),
    reductionPolicy: 'ANYTIME_WITH_CREDIT',
  });
  if (!r.ok) return null;
  const days = daysBetween(serviceStart, addDays(period.end, 1));
  const periodDays = daysBetween(period.start, addDays(fullEnd, 1));
  const ratio = new Decimal(days).dividedBy(periodDays);
  // The engine bills to the full period end; recompute when the term cuts the period short.
  const amount = period.end === fullEnd
    ? r.net
    : new Decimal(unitPrice).times(quantity).times(ratio).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return {
    periodStart: period.start, periodEnd: period.end, serviceStart, days, periodDays,
    factor: ratio.toDecimalPlaces(10).toString(), amount: amount.toFixed(2),
  };
}
