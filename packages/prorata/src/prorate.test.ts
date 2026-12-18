import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CYCLE_MONTHS, fromPaise, prorate, ProrateError, toPaise, type ProrateInput } from './prorate.js';

const base: ProrateInput = {
  unitPricePaise: 1_200_000, seats: 5, cycle: 'ANNUAL', termStart: '2026-04-01', termEnd: '2027-03-31', effectiveDate: '2026-12-18',
};
const code = (input: Partial<ProrateInput>) => {
  try {
    prorate({ ...base, ...input });
  } catch (e) {
    return e instanceof ProrateError ? e.code : 'OTHER';
  }
  return 'OK';
};

describe('prorate', () => {
  it('prices the worked example: 5 users on 18 Dec 2026 against a 1 Apr 2026 to 31 Mar 2027 term', () => {
    const r = prorate(base);
    expect(r).toEqual({
      periodStart: '2026-04-01', periodEnd: '2027-03-31', remainingDays: 104, cycleDays: 365,
      perUserPaise: 341_918, subtotalPaise: 1_709_590,
    });
    expect(fromPaise(r.perUserPaise)).toBe('3419.18');
    expect(fromPaise(r.subtotalPaise)).toBe('17095.90');
  });

  it('rounds per user, then multiplies (not on the total)', () => {
    // 1200000 × 104 / 365 = 341917.81 → 341918; × 5 = 1709590, where rounding the total would give 1709589.
    expect(prorate(base).subtotalPaise).toBe(341_918 * 5);
    // Half up: 100 × 1 / 8 = 12.5 → 13.
    expect(prorate({ unitPricePaise: 100, seats: 1, cycle: 'MONTHLY', termStart: '2027-02-01', termEnd: '2028-01-31', effectiveDate: '2027-02-28' }).perUserPaise)
      .toBe(4); // 100 × 1 / 28 = 3.57 → 4
    expect(prorate({ unitPricePaise: 5, seats: 1, cycle: 'MONTHLY', termStart: '2027-02-01', termEnd: '2028-01-31', effectiveDate: '2027-02-15' }).perUserPaise)
      .toBe(3); // 5 × 14 / 28 = 2.5 → 3
  });

  it('charges a full period on the start date and one day on the end date', () => {
    expect(prorate({ ...base, effectiveDate: '2026-04-01' })).toMatchObject({ remainingDays: 365, cycleDays: 365, perUserPaise: 1_200_000 });
    expect(prorate({ ...base, effectiveDate: '2027-03-31' })).toMatchObject({ remainingDays: 1, cycleDays: 365, perUserPaise: 3288 });
  });

  it('counts 366 days when the period spans 29 February', () => {
    const r = prorate({ ...base, termStart: '2027-04-01', termEnd: '2028-03-31', effectiveDate: '2028-02-29' });
    expect(r).toMatchObject({ cycleDays: 366, remainingDays: 32 });
    expect(r.perUserPaise).toBe(Math.round((1_200_000 * 32) / 366));
  });

  it('uses the current month for monthly billing, including month ends', () => {
    const monthly = { ...base, unitPricePaise: 110_000, cycle: 'MONTHLY' as const };
    expect(prorate({ ...monthly, effectiveDate: '2026-12-18' })).toMatchObject({
      periodStart: '2026-12-01', periodEnd: '2026-12-31', cycleDays: 31, remainingDays: 14, perUserPaise: 49_677,
    });
    // Last day of a month: one day of that month.
    expect(prorate({ ...monthly, effectiveDate: '2027-02-28' })).toMatchObject({ periodStart: '2027-02-01', cycleDays: 28, remainingDays: 1 });
    // A term anchored on the 31st keeps its anchor through short months.
    expect(prorate({ ...monthly, termStart: '2027-01-31', termEnd: '2028-01-30', effectiveDate: '2027-03-01' }))
      .toMatchObject({ periodStart: '2027-02-28', periodEnd: '2027-03-30', cycleDays: 31, remainingDays: 30 });
  });

  it('bills to the end of the current year on a multi-year annual term, and stops at the term end', () => {
    expect(prorate({ ...base, termEnd: '2029-03-31', effectiveDate: '2027-12-18' }))
      .toMatchObject({ periodStart: '2027-04-01', periodEnd: '2028-03-31', remainingDays: 105, cycleDays: 366 });
    // A term that ends before the natural period end: the days left still count against a full cycle.
    expect(prorate({ ...base, termEnd: '2027-01-31', effectiveDate: '2027-01-01' })).toMatchObject({ periodEnd: '2027-01-31', remainingDays: 31, cycleDays: 365 });
  });

  it('uses the current quarter or half-year, anchored on the term start', () => {
    // ₹2,400 a month: a quarter is ₹7,200, a half-year ₹14,400.
    expect(prorate({ ...base, unitPricePaise: 720_000, cycle: 'QUARTERLY' }))
      .toMatchObject({ periodStart: '2026-10-01', periodEnd: '2026-12-31', remainingDays: 14, cycleDays: 92, perUserPaise: 109_565, subtotalPaise: 547_825 });
    expect(prorate({ ...base, unitPricePaise: 1_440_000, cycle: 'HALF_YEARLY' }))
      .toMatchObject({ periodStart: '2026-10-01', periodEnd: '2027-03-31', remainingDays: 104, cycleDays: 182, perUserPaise: 822_857 });
    expect(prorate({ ...base, cycle: 'QUARTERLY', termStart: '2026-01-31', termEnd: '2027-01-30', effectiveDate: '2026-05-15' }))
      .toMatchObject({ periodStart: '2026-04-30', periodEnd: '2026-07-30', cycleDays: 92 });
    expect(CYCLE_MONTHS).toEqual({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 });
  });

  it('refuses invalid input', () => {
    expect(code({ effectiveDate: '2027-04-01' })).toBe('AFTER_TERM_END');
    expect(code({ effectiveDate: '2026-03-31' })).toBe('BEFORE_TERM_START');
    expect(code({ effectiveDate: '2026-02-30' })).toBe('INVALID_DATE');
    expect(code({ effectiveDate: '18-12-2026' })).toBe('INVALID_DATE');
    expect(code({ termEnd: '2026-03-01' })).toBe('INVALID_TERM');
    expect(code({ cycle: 'WEEKLY' as never })).toBe('INVALID_TERM');
    expect(code({ seats: 0 })).toBe('INVALID_SEATS');
    expect(code({ seats: 1.5 })).toBe('INVALID_SEATS');
    expect(code({ unitPricePaise: -1 })).toBe('INVALID_PRICE');
    expect(code({ unitPricePaise: 10.5 })).toBe('INVALID_PRICE');
    expect(code({ unitPricePaise: Number.MAX_SAFE_INTEGER })).toBe('INVALID_PRICE');
  });

  it('never charges more than a full cycle per user, and never less than zero', () => {
    fc.assert(fc.property(
      fc.integer({ min: 0, max: 100_000_000 }), fc.integer({ min: 0, max: 364 }), fc.constantFrom('MONTHLY' as const, 'QUARTERLY' as const, 'HALF_YEARLY' as const, 'ANNUAL' as const),
      (price, offset, cycle) => {
        const eff = new Date(Date.UTC(2026, 3, 1 + offset)).toISOString().slice(0, 10);
        const r = prorate({ unitPricePaise: price, seats: 3, cycle, termStart: '2026-04-01', termEnd: '2027-03-31', effectiveDate: eff });
        return r.perUserPaise >= 0 && r.perUserPaise <= price && r.subtotalPaise === r.perUserPaise * 3 && r.remainingDays <= r.cycleDays;
      },
    ));
  });
});

describe('paise', () => {
  it('converts rupee strings exactly', () => {
    expect(toPaise('12000')).toBe(1_200_000);
    expect(toPaise('12000.5')).toBe(1_200_050);
    expect(toPaise('0.07')).toBe(7);
    expect(() => toPaise('1.234')).toThrow(ProrateError);
    expect(fromPaise(1_709_590)).toBe('17095.90');
    expect(fromPaise(5)).toBe('0.05');
    expect(fromPaise(-5)).toBe('-0.05');
  });
});
