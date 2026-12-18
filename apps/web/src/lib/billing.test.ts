import { describe, expect, it } from 'vitest';
import { cycleWord, periodWord, termPrice, termsFor } from './billing';

describe('price book', () => {
  const book = { priceMonthly: '3000', priceAnnual: '2400', priceQuarterly: '2400.10' };

  it('prices a line at the monthly rate × the months in its period, to the paisa', () => {
    expect(termPrice(book, 'Monthly')).toBe('3000.00');
    expect(termPrice(book, 'Annual')).toBe('28800.00');
    expect(termPrice(book, 'Quarterly')).toBe('7200.30');
    expect(termPrice(book, 'Half-yearly')).toBeNull();
  });

  it('offers only the terms with a price, or every term for a product without a price book', () => {
    expect(termsFor(book)).toEqual(['Monthly', 'Quarterly', 'Annual']);
    expect(termsFor({})).toEqual(['Monthly', 'Quarterly', 'Half-yearly', 'Annual']);
  });

  it('names one billing period', () => {
    expect(['Monthly', 'Quarterly', 'Half-yearly', 'Annual'].map(periodWord)).toEqual(['month', 'quarter', 'half-year', 'year']);
    expect(cycleWord('HALF_YEARLY')).toBe('half-year');
  });
});
