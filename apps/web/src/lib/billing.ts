/** Billing terms for recurring products (Software, AMC) and the product price book. Mirrors the API's licences/schedule. */

export const TERMS = ['Monthly', 'Quarterly', 'Half-yearly', 'Annual'] as const;
export type Term = (typeof TERMS)[number];

export const TERM_MONTHS: Record<Term, number> = { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, Annual: 12 };

/** Price-book field per term: price per user per month when billed on that term. */
export const PRICE_FIELD = {
  Monthly: 'priceMonthly', Quarterly: 'priceQuarterly', 'Half-yearly': 'priceHalfYearly', Annual: 'priceAnnual',
} as const satisfies Record<Term, string>;

export type PriceBook = Partial<Record<(typeof PRICE_FIELD)[Term], string | null>>;

const CYCLE_TERM: Record<string, Term> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', ANNUAL: 'Annual' };
export const termOfCycle = (cycle: string): Term => CYCLE_TERM[cycle] ?? 'Annual';
export const isTerm = (v: unknown): v is Term => (TERMS as readonly unknown[]).includes(v);

/** One billing period in words: "month", "quarter", "half-year", "year". */
export function periodWord(term: string | null | undefined): string {
  return ({ Monthly: 'month', Quarterly: 'quarter', 'Half-yearly': 'half-year' } as Record<string, string>)[term ?? ''] ?? 'year';
}
export const cycleWord = (cycle: string) => periodWord(termOfCycle(cycle));

/** The line price for a term: the price book's monthly rate × the months in one period, in rupees to 2 places. */
export function termPrice(book: PriceBook | null | undefined, term: Term): string | null {
  const rate = book?.[PRICE_FIELD[term]];
  if (rate === null || rate === undefined || rate === '' || Number.isNaN(Number(rate))) return null;
  // Whole paise: rate in paise × months, so 2400.10 × 3 stays exact.
  const paise = Math.round(Number(rate) * 100) * TERM_MONTHS[term];
  return (paise / 100).toFixed(2);
}

/** Terms a product sells: those with a price. Old lines on products without a price book offer every term. */
export function termsFor(book: PriceBook | null | undefined): Term[] {
  const t = TERMS.filter((x) => termPrice(book, x) != null);
  return t.length ? [...t] : [...TERMS];
}
