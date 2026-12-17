import { addDays, addMonths, compareDates, daysBetween, type LocalDate } from '@crm/prorata';
import { Decimal } from '@crm/money';

/** Billing terms offered on recurring products and lines. */
export const BILLING_TERMS = ['Monthly', 'Annual'] as const;
export type BillingTerm = (typeof BILLING_TERMS)[number];

/** Months in one billing period. Quarterly and half-yearly remain for lines sold before billing terms. */
export const FREQUENCY_MONTHS: Record<string, number> = { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, Annual: 12, Yearly: 12 };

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
  periodDays: number;
  /** Price per month: the unit price divided by the months in a billing period. */
  monthlyRate: string;
  /** Whole months billed at the monthly rate. */
  months: number;
  /** Part months: each billed as monthly rate × days / days in that calendar month. */
  partMonths: { from: LocalDate; to: LocalDate; days: number; daysInMonth: number }[];
  /** Share of a full billing period billed, 10 dp. 1 for a whole period. */
  factor: string;
  /** Pre-discount amount for the line, rounded half-up to paise. */
  amount: string;
}

const daysInMonth = (d: LocalDate) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).getUTCDate();

/**
 * What a recurring line from serviceStart bills: the rest of its billing period. Billing months follow the term's
 * start day (26 Dec to 25 Jan is one month). Whole months bill the monthly rate (unit price / months per period);
 * a part month bills the monthly rate / days in the calendar month it starts in × the days used.
 * Add-ons therefore end with the original line and the next period bills the full new quantity.
 *
 * Annual ₹12,000 (₹1,000 a month) from 26 Mar, added on 16 Dec: 16–25 Dec is 10/31 of a month, then 3 whole
 * months to 25 Mar: ₹1,000 × (3 + 10/31) = ₹3,322.58 per licence.
 */
export function billLine(s: Schedule, serviceStart: LocalDate, unitPrice: string, quantity: string): ProrataBreakdown | null {
  const period = periodContaining(s, serviceStart);
  if (!period) return null;
  const m = frequencyMonths(s.billingFrequency);
  const anchor = Number(s.termStart.slice(8, 10));
  const monthly = new Decimal(unitPrice).dividedBy(m);
  const stop = addDays(period.end, 1);

  // Month boundaries of the period, on the term's day of month.
  let j = period.index * m;
  while (compareDates(addMonths(s.termStart, j, anchor), serviceStart) < 0) j += 1;
  const partMonths: ProrataBreakdown['partMonths'] = [];
  let fraction = new Decimal(0);
  let months = 0;
  const firstBoundary = addMonths(s.termStart, j, anchor);
  const leadEnd = compareDates(firstBoundary, stop) < 0 ? firstBoundary : stop;
  if (compareDates(serviceStart, leadEnd) < 0) {
    const days = daysBetween(serviceStart, leadEnd);
    const dim = daysInMonth(serviceStart);
    partMonths.push({ from: serviceStart, to: addDays(leadEnd, -1), days, daysInMonth: dim });
    fraction = fraction.plus(new Decimal(days).dividedBy(dim));
  }
  let cursor = leadEnd;
  while (compareDates(cursor, stop) < 0) {
    j += 1;
    const next = addMonths(s.termStart, j, anchor);
    if (compareDates(next, stop) <= 0) {
      months += 1;
      cursor = next;
    } else {
      // The term ends part-way through a month.
      const days = daysBetween(cursor, stop);
      const dim = daysInMonth(cursor);
      partMonths.push({ from: cursor, to: period.end, days, daysInMonth: dim });
      fraction = fraction.plus(new Decimal(days).dividedBy(dim));
      cursor = stop;
    }
  }
  const units = fraction.plus(months);
  const amount = monthly.times(units).times(quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const fullEnd = addDays(addMonths(period.start, m, anchor), -1);
  return {
    periodStart: period.start, periodEnd: period.end, serviceStart,
    days: daysBetween(serviceStart, stop), periodDays: daysBetween(period.start, addDays(fullEnd, 1)),
    monthlyRate: monthly.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2), months, partMonths,
    factor: units.dividedBy(m).toDecimalPlaces(10).toString(), amount: amount.toFixed(2),
  };
}
