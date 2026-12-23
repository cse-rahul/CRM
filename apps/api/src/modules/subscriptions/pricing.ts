import { addDays, addMonths, CYCLE_MONTHS, fromPaise, parseDate, prorate, ProrateError, toPaise, type BillingCycle } from '@crm/prorata';
import type { Subscription } from '@prisma/client';
import type { Tx } from '../../core/database/database.service';
import type { LineSnapshot } from '../defs';
import { cycleOfTerm, PRICE_FIELDS, termEndFor, termOfCycle, termPrice } from '../licences/schedule';

/**
 * Pricing for licence changes, shared by the upsell preview, deal creation and the document engine, so the formula
 * lives in one place (prorate() in @crm/prorata).
 */

export type SubscriptionRow = Pick<Subscription, 'id' | 'billingCycle' | 'unitPrice' | 'startDate' | 'endDate' | 'seats' | 'status'>;

export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const cycleOf = cycleOfTerm;
export const termOf = termOfCycle;
const cycleMonthsOf = (cycle: string) => CYCLE_MONTHS[cycle as BillingCycle] ?? 12;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 18-Dec-2026 */
export function formatDay(date: string): string {
  const { y, m, d } = parseDate(date);
  return `${String(d).padStart(2, '0')}-${MONTHS[m - 1]}-${y}`;
}

/** Today in India, as YYYY-MM-DD. CRM_TODAY (YYYY-MM-DD) pins it, for tests that must not depend on the calendar. */
export const todayIst = () => (/^\d{4}-\d{2}-\d{2}$/.test(process.env.CRM_TODAY ?? '') ? process.env.CRM_TODAY! : new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));

/** An ACTIVE subscription past its end date reads as EXPIRED. */
export function effectiveStatus(sub: Pick<Subscription, 'status' | 'endDate'>, today = todayIst()): 'ACTIVE' | 'EXPIRED' | 'CANCELLED' {
  if (sub.status === 'CANCELLED') return 'CANCELLED';
  return ymd(sub.endDate) < today ? 'EXPIRED' : 'ACTIVE';
}

/**
 * Users added to a subscription from effectiveDate, co-terminous: price per user for the days left in the current
 * billing period (rounded to paise per user), same cycle, same end date.
 */
export function addSeatsSnapshot(
  sub: SubscriptionRow, effectiveDate: string, listPrice = sub.unitPrice.toFixed(2), priceSource: PriceSource = 'CONTRACT',
): LineSnapshot {
  const r = prorate({
    unitPricePaise: toPaise(listPrice), seats: 1, cycle: sub.billingCycle as BillingCycle,
    termStart: ymd(sub.startDate), termEnd: ymd(sub.endDate), effectiveDate,
  });
  return {
    kind: 'ADD_SEATS', billingCycle: sub.billingCycle as BillingCycle, listPrice, unitPrice: fromPaise(r.perUserPaise),
    effectiveDate, periodStart: r.periodStart, periodEnd: r.periodEnd, endDate: ymd(sub.endDate),
    remainingDays: r.remainingDays, cycleDays: r.cycleDays, seatsBefore: sub.seats, priceSource,
  };
}

/** A new product sold to run until another subscription's end date (cross-sell aligned to the parent). */
export function coTermSnapshot(listPrice: string, cycle: BillingCycle, parent: SubscriptionRow, effectiveDate: string): LineSnapshot {
  const r = prorate({
    unitPricePaise: toPaise(listPrice), seats: 1, cycle, termStart: ymd(parent.startDate), termEnd: ymd(parent.endDate), effectiveDate,
  });
  return {
    kind: 'CO_TERM', billingCycle: cycle, listPrice, unitPrice: fromPaise(r.perUserPaise), effectiveDate,
    periodStart: r.periodStart, periodEnd: r.periodEnd, endDate: ymd(parent.endDate), remainingDays: r.remainingDays, cycleDays: r.cycleDays,
  };
}

/** Whole months in the current term (1 Apr 2026 to 31 Mar 2027 is 12), at least one cycle. */
export function termMonths(sub: Pick<Subscription, 'startDate' | 'endDate' | 'billingCycle'>): number {
  const start = ymd(sub.startDate);
  const stop = addDays(ymd(sub.endDate), 1);
  const anchor = parseDate(start).d;
  let months = 0;
  while (months < 120 && addMonths(start, months + 1, anchor) <= stop) months += 1;
  return Math.max(months, cycleMonthsOf(sub.billingCycle));
}

/** Renewal: every current user, at the full cycle price, for another term of the same length from the day after the end. */
export function renewalSnapshot(sub: SubscriptionRow & Pick<Subscription, 'startDate'>, listPrice = sub.unitPrice.toFixed(2)): LineSnapshot {
  const start = addDays(ymd(sub.endDate), 1);
  const months = termMonths(sub);
  const cycleMonths = cycleMonthsOf(sub.billingCycle);
  return {
    kind: 'RENEWAL', billingCycle: sub.billingCycle as BillingCycle, listPrice, unitPrice: listPrice, effectiveDate: start,
    periodStart: start, periodEnd: termEndFor(start, cycleMonths), endDate: termEndFor(start, months), seatsBefore: sub.seats,
  };
}

/** "Add-on 5 users, 18-Dec-2026 to 31-Mar-2027 (104/365 days)" */
export function lineDescription(name: string, seats: number, s: LineSnapshot): string {
  const users = `${seats} user${seats === 1 ? '' : 's'}`;
  const span = `${formatDay(s.effectiveDate)} to ${formatDay(s.kind === 'RENEWAL' ? s.endDate : s.periodEnd)}`;
  if (s.kind === 'RENEWAL') return `Renewal ${users}, ${span}`;
  const days = s.remainingDays && s.cycleDays ? ` (${s.remainingDays}/${s.cycleDays} days)` : '';
  return s.kind === 'ADD_SEATS' ? `Add-on ${users}, ${span}${days}` : `${name}: ${users}, ${span}${days}`;
}

/**
 * The price new licences on a subscription are sold at: today's price-book rate for its billing term × the months in a
 * period. Existing users keep the price they were sold at; only users added (or a renewal) from now on take this one.
 * Falls back to the subscription's own price when the product has no rate for the term.
 */
export async function latestListPrice(tx: Tx, sub: Pick<Subscription, 'productId' | 'billingCycle' | 'unitPrice'>): Promise<string> {
  const term = termOfCycle(sub.billingCycle);
  const product = sub.productId ? await tx.product.findUnique({ where: { id: sub.productId }, select: { [PRICE_FIELDS[term]]: true } }) : null;
  return termPrice(product?.[PRICE_FIELDS[term]] as { toString(): string } | null | undefined, term) ?? sub.unitPrice.toFixed(2);
}

export type PriceSource = 'CONTRACT' | 'PRICE_BOOK';

/**
 * The price users added to a subscription are sold at: the customer's contracted rate — the per-user cycle price and
 * billing term of the invoice that started or last renewed the subscription — so an add-on never reprices the
 * contract. The price book is only the fallback, for a subscription with no rate of its own.
 */
export async function addOnListPrice(tx: Tx, sub: Pick<Subscription, 'productId' | 'billingCycle' | 'unitPrice'>): Promise<{ listPrice: string; priceSource: PriceSource }> {
  if (sub.unitPrice.greaterThan(0)) return { listPrice: sub.unitPrice.toFixed(2), priceSource: 'CONTRACT' };
  return { listPrice: await latestListPrice(tx, sub), priceSource: 'PRICE_BOOK' };
}

export { ProrateError };
