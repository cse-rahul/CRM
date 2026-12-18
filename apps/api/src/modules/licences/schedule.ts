import { addDays, addMonths, compareDates, daysBetween, fromPaise, prorate, toPaise, type BillingCycle, type LocalDate } from '@crm/prorata';
import { Decimal } from '@crm/money';

/** Billing terms offered on recurring products and lines. */
export const BILLING_TERMS = ['Monthly', 'Quarterly', 'Half-yearly', 'Annual'] as const;
export type BillingTerm = (typeof BILLING_TERMS)[number];

/** Months in one billing period. 'Yearly' remains for lines sold before billing terms. */
export const FREQUENCY_MONTHS: Record<string, number> = { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, Annual: 12, Yearly: 12 };

/** A line's billing term as a subscription's billing cycle, and back. */
const TERM_CYCLE: Record<string, BillingCycle> = { Monthly: 'MONTHLY', Quarterly: 'QUARTERLY', 'Half-yearly': 'HALF_YEARLY', Annual: 'ANNUAL', Yearly: 'ANNUAL' };
const CYCLE_TERM: Record<BillingCycle, BillingTerm> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', ANNUAL: 'Annual' };
export const cycleOfTerm = (term: string | null | undefined): BillingCycle => TERM_CYCLE[term ?? ''] ?? 'ANNUAL';
export const termOfCycle = (cycle: string): BillingTerm => CYCLE_TERM[cycle as BillingCycle] ?? 'Annual';

/** One billing period in words: per "month", "quarter", "half-year", "year". */
export const periodWord = (term: string | null | undefined): string => ({ Monthly: "month", Quarterly: "quarter", "Half-yearly": "half-year" } as Record<string, string>)[term ?? ""] ?? "year";

/** Product price-book field per term: the price per user per month when billed on that term. */
export const PRICE_FIELDS: Record<BillingTerm, 'priceMonthly' | 'priceQuarterly' | 'priceHalfYearly' | 'priceAnnual'> = {
  Monthly: 'priceMonthly', Quarterly: 'priceQuarterly', 'Half-yearly': 'priceHalfYearly', Annual: 'priceAnnual',
};

/** The line price for a term: the monthly rate × the months in one billing period, to the paisa. */
export function termPrice(ratePerMonth: string | number | { toString(): string } | null | undefined, term: string): string | null {
  if (ratePerMonth === null || ratePerMonth === undefined) return null;
  return new Decimal(String(ratePerMonth)).times(frequencyMonths(term)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/** Whole billing periods in a term of `months`, at least one: 14 months quarterly → 12. */
export function wholeTermMonths(months: number, term: string): number {
  const m = frequencyMonths(term);
  return Math.max(m, months - (months % m));
}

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

/** Every billing period of the term. */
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
  /** Days in a full billing period (365 or 366 a year; 28 to 31 a month). */
  periodDays: number;
  /** Price per unit for the days billed: round(unit price × days / periodDays), in rupees. */
  perUnit: string;
  /** days / periodDays, 10 dp. 1 for a whole period. */
  factor: string;
  /** Pre-discount amount for the line: perUnit × quantity, in rupees. */
  amount: string;
}

/**
 * What a recurring line from serviceStart bills: the rest of its billing period, by calendar days.
 * perUnit = round(unit price × days left in the period / days in the period), in whole paise; then × quantity.
 * Add-ons therefore end with the original line and the next period bills the full new quantity.
 *
 * Annual ₹12,000 for 1 Apr 2026 to 31 Mar 2027, added on 18 Dec 2026: 104/365 days = ₹3,419.18 a licence.
 */
export function billLine(s: Schedule, serviceStart: LocalDate, unitPrice: string, quantity: string): ProrataBreakdown | null {
  const period = periodContaining(s, serviceStart);
  if (!period) return null;
  const r = prorate({
    unitPricePaise: toPaise(new Decimal(unitPrice).toFixed(2)), seats: 1, cycle: cycleOfTerm(s.billingFrequency),
    termStart: s.termStart, termEnd: s.termEnd, effectiveDate: serviceStart,
  });
  const perUnit = fromPaise(r.perUserPaise);
  return {
    periodStart: r.periodStart, periodEnd: r.periodEnd, serviceStart, days: r.remainingDays, periodDays: r.cycleDays, perUnit,
    factor: new Decimal(r.remainingDays).dividedBy(r.cycleDays).toDecimalPlaces(10).toString(),
    amount: new Decimal(perUnit).times(quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
  };
}
