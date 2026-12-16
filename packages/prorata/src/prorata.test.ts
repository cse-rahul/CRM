import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Decimal } from '@crm/money';
import { computeLineTax } from '@crm/gst';

function computeLineTaxForTest(taxable: Decimal) {
  const t = computeLineTax(taxable, '18', 'INTRA');
  return { cgst: t.cgst.toFixed(2), sgst: t.sgst.toFixed(2), total: t.total.toFixed(2) };
}
import {
  calculateProrata, addDays, addMonths, daysBetween, days360, wholeMonthsBetween,
  parseDate, isLeapYear, daysInMonth, compareDates,
  type ProrataInput, type ProrataResult,
} from './index.js';

const D = (v: string | number) => new Decimal(v);

const base: ProrataInput = {
  unitPrice: D('12000'),
  periodStart: '2026-03-26',
  periodEnd: '2027-03-25',
  effectiveDate: '2026-12-16',
  scenario: { kind: 'ADD', qty: D(5) },
  dayCount: 'ACTUAL',
  rounding: 'HALF_UP',
  minimumCharge: D(0),
  reductionPolicy: 'ANYTIME_WITH_CREDIT',
};

function ok(r: ProrataResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
}

describe('design pack worked examples', () => {
  it('acceptance test: add 5 licences, 100 of 365 days → ₹16,438.36, total ₹19,397.26', () => {
    const r = ok(calculateProrata(base));
    expect(r.lines).toHaveLength(1);
    const [l] = r.lines;
    expect(l!.remainingDays).toBe(100);
    expect(l!.periodDays).toBe(365);
    expect(l!.periodStart).toBe('2026-12-16');
    expect(l!.periodEnd).toBe('2027-03-25');
    expect(l!.factor.toString()).toBe('0.2739726027');
    expect(r.net.toFixed(2)).toBe('16438.36');
    const tax = computeLineTaxForTest(r.net);
    expect(tax.cgst).toBe('1479.45');
    expect(tax.sgst).toBe('1479.45');
    expect(tax.total).toBe('19397.26');
  });

  it('upgrade: 10 licences ₹6,000 → ₹12,000 plan; lines rounded on their own', () => {
    const r = ok(calculateProrata({
      ...base,
      scenario: { kind: 'PLAN_CHANGE', oldUnitPrice: D(6000), newUnitPrice: D(12000), oldQty: D(10), newQty: D(10) },
    }));
    expect(r.lines.map((l) => l.amount.toFixed(2))).toEqual(['-16438.36', '32876.71']);
    expect(r.lines.map((l) => l.sign)).toEqual([-1, 1]);
    expect(r.net.toFixed(2)).toBe('16438.35');
  });

  it('reduce 3 licences, Microsoft NCE style, after the 7-day window → CREDIT_NOT_ALLOWED', () => {
    const r = calculateProrata({
      ...base,
      scenario: { kind: 'REDUCE', qty: D(3) },
      reductionPolicy: 'WINDOW_THEN_RENEWAL',
      cancellationWindowEnds: '2026-04-01',
    });
    expect(r).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
  });

  it('same-day start → factor 1, full period charged', () => {
    const r = ok(calculateProrata({ ...base, effectiveDate: base.periodStart }));
    expect(r.lines[0]!.factor.toString()).toBe('1');
    expect(r.net.toFixed(2)).toBe('60000.00');
  });

  it('zero days left (effective = renewal date) → EFFECTIVE_AFTER_PERIOD', () => {
    expect(calculateProrata({ ...base, effectiveDate: '2027-03-26' })).toEqual({ ok: false, reason: 'EFFECTIVE_AFTER_PERIOD' });
  });
});

describe('edge cases', () => {
  it('one remaining day', () => {
    const r = ok(calculateProrata({ ...base, effectiveDate: '2027-03-25' }));
    expect(r.lines[0]!.remainingDays).toBe(1);
    expect(r.net.toFixed(2)).toBe('164.38'); // 60000 / 365
  });

  it('leap year: period containing 29 Feb 2028 has 366 days', () => {
    const r = ok(calculateProrata({ ...base, periodStart: '2027-04-01', periodEnd: '2028-03-31', effectiveDate: '2028-02-29' }));
    expect(r.lines[0]!.periodDays).toBe(366);
    expect(r.lines[0]!.remainingDays).toBe(32);
    expect(r.net.toFixed(2)).toBe('5245.90'); // 60000 × 32 / 366
  });

  it('future-dated effective date inside the period', () => {
    const r = ok(calculateProrata({ ...base, effectiveDate: '2027-01-01' }));
    expect(r.lines[0]!.remainingDays).toBe(84);
  });

  it('multi-year term billed upfront', () => {
    const r = ok(calculateProrata({ ...base, unitPrice: D(36000), periodStart: '2026-04-01', periodEnd: '2029-03-31', effectiveDate: '2027-04-01', scenario: { kind: 'ADD', qty: D(1) } }));
    expect(r.lines[0]!.periodDays).toBe(1096);
    expect(r.lines[0]!.remainingDays).toBe(731);
    expect(r.net.toFixed(2)).toBe('24010.95');
  });

  it('monthly and quarterly cycles', () => {
    const monthly = ok(calculateProrata({ ...base, unitPrice: D(1000), periodStart: '2027-01-01', periodEnd: '2027-01-31', effectiveDate: '2027-01-17', scenario: { kind: 'ADD', qty: D(1) } }));
    expect(monthly.lines[0]!.remainingDays).toBe(15);
    expect(monthly.net.toFixed(2)).toBe('483.87');
    const quarterly = ok(calculateProrata({ ...base, unitPrice: D(3000), periodStart: '2027-01-01', periodEnd: '2027-03-31', effectiveDate: '2027-03-01', scenario: { kind: 'ADD', qty: D(1) } }));
    expect(quarterly.lines[0]!.periodDays).toBe(90);
    expect(quarterly.net.toFixed(2)).toBe('1033.33');
  });

  it('refuses an effective date before the period and a reversed period', () => {
    expect(calculateProrata({ ...base, effectiveDate: '2026-03-25' })).toEqual({ ok: false, reason: 'INVALID_PERIOD' });
    expect(calculateProrata({ ...base, periodEnd: '2026-03-01' })).toEqual({ ok: false, reason: 'INVALID_PERIOD' });
  });

  it('refuses bad numbers', () => {
    expect(() => calculateProrata({ ...base, unitPrice: D(-1) })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, minimumCharge: D(-1) })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'ADD', qty: D(0) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'REDUCE', qty: D(-2) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'PLAN_CHANGE', oldUnitPrice: D(1), newUnitPrice: D(1), oldQty: D(0), newQty: D(1) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'PLAN_CHANGE', oldUnitPrice: D(-1), newUnitPrice: D(1), oldQty: D(1), newQty: D(1) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'PLAN_CHANGE', oldUnitPrice: D(1), newUnitPrice: D(-1), oldQty: D(1), newQty: D(1) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'PLAN_CHANGE', oldUnitPrice: D(1), newUnitPrice: D(1), oldQty: D(1), newQty: D(0) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: '2027-06-30', qty: D(0) } })).toThrow(RangeError);
    expect(() => calculateProrata({ ...base, unitPrice: new Decimal(NaN) })).toThrow(RangeError);
  });
});

describe('day-count bases', () => {
  it('FIXED_365 uses 365 × months / 12', () => {
    const r = ok(calculateProrata({ ...base, dayCount: 'FIXED_365' }));
    expect(r.lines[0]!.periodDays).toBe(365);
    expect(r.net.toFixed(2)).toBe('16438.36');
    const monthly = ok(calculateProrata({ ...base, dayCount: 'FIXED_365', unitPrice: D(1000), periodStart: '2027-01-01', periodEnd: '2027-01-31', effectiveDate: '2027-01-01', scenario: { kind: 'ADD', qty: D(1) } }));
    expect(monthly.lines[0]!.factor.toString()).toBe('1'); // 31 / 30.4167 is capped at 1
    expect(monthly.net.toFixed(2)).toBe('1000.00');
  });

  it('THIRTY_360 counts every month as 30 days', () => {
    const r = ok(calculateProrata({ ...base, dayCount: 'THIRTY_360' }));
    expect(r.lines[0]!.periodDays).toBe(360);
    expect(r.lines[0]!.remainingDays).toBe(100); // 16 Dec → 26 Mar: 15 + 30 + 30 + 25
    expect(r.net.toFixed(2)).toBe('16666.67');
  });

  it('THIRTY_360 treats the last day of February as day 30', () => {
    const r = ok(calculateProrata({ ...base, dayCount: 'THIRTY_360', unitPrice: D(3000), periodStart: '2027-01-01', periodEnd: '2027-03-31', effectiveDate: '2027-02-28', scenario: { kind: 'ADD', qty: D(1) } }));
    expect(r.lines[0]!.remainingDays).toBe(31);
    expect(r.lines[0]!.periodDays).toBe(90);
  });

  it('fixed bases need a whole number of months', () => {
    expect(calculateProrata({ ...base, dayCount: 'FIXED_365', periodEnd: '2027-03-20' })).toEqual({ ok: false, reason: 'INVALID_PERIOD' });
    expect(calculateProrata({ ...base, dayCount: 'THIRTY_360', periodEnd: '2027-03-20' })).toEqual({ ok: false, reason: 'INVALID_PERIOD' });
  });
});

describe('minimum charge', () => {
  it('raises a small charge to the minimum', () => {
    const r = ok(calculateProrata({ ...base, unitPrice: D(365), effectiveDate: '2027-03-25', scenario: { kind: 'ADD', qty: D(1) }, minimumCharge: D(100) }));
    expect(r.net.toFixed(2)).toBe('100.00');
    expect(r.warnings).toEqual(['MINIMUM_CHARGE_APPLIED']);
  });
  it('never applies to credits or zero charges', () => {
    const credit = ok(calculateProrata({ ...base, unitPrice: D(365), effectiveDate: '2027-03-25', scenario: { kind: 'REDUCE', qty: D(1) }, minimumCharge: D(100) }));
    expect(credit.net.toFixed(2)).toBe('-1.00');
    expect(credit.warnings).toEqual([]);
    const zero = ok(calculateProrata({ ...base, unitPrice: D(0), minimumCharge: D(100) }));
    expect(zero.net.toFixed(2)).toBe('0.00');
  });
});

describe('reduction policies', () => {
  const reduce = { ...base, scenario: { kind: 'REDUCE' as const, qty: D(3) } };

  it('ANYTIME_WITH_CREDIT gives a credit, but not before the commitment ends', () => {
    expect(ok(calculateProrata(reduce)).net.toFixed(2)).toBe('-9863.01');
    expect(calculateProrata({ ...reduce, commitmentEndDate: '2027-01-01' })).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
    expect(calculateProrata({ ...reduce, commitmentEndDate: '2026-12-16' }).ok).toBe(true);
  });

  it('WINDOW_THEN_RENEWAL allows a credit inside the window only', () => {
    const p = { ...reduce, reductionPolicy: 'WINDOW_THEN_RENEWAL' as const };
    expect(calculateProrata({ ...p, cancellationWindowEnds: '2026-12-22' }).ok).toBe(true);
    expect(calculateProrata({ ...p, cancellationWindowEnds: '2026-12-16' }).ok).toBe(true);
    expect(calculateProrata({ ...p, cancellationWindowEnds: '2026-12-15' })).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
    expect(calculateProrata(p)).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
  });

  it('RENEWAL_ONLY never credits mid-term', () => {
    expect(calculateProrata({ ...reduce, reductionPolicy: 'RENEWAL_ONLY' })).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
  });

  it('a downgrade is a reduction; an upgrade is always allowed', () => {
    const down = { kind: 'PLAN_CHANGE' as const, oldUnitPrice: D(12000), newUnitPrice: D(6000), oldQty: D(10), newQty: D(10) };
    expect(calculateProrata({ ...base, scenario: down, reductionPolicy: 'RENEWAL_ONLY' })).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
    expect(ok(calculateProrata({ ...base, scenario: down })).net.toFixed(2)).toBe('-16438.35');
    const up = { ...down, oldUnitPrice: D(6000), newUnitPrice: D(12000) };
    expect(calculateProrata({ ...base, scenario: up, reductionPolicy: 'RENEWAL_ONLY' }).ok).toBe(true);
  });
});

describe('co-terming', () => {
  it('extends the term and charges the extra days at the period rate', () => {
    const r = ok(calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: '2027-06-30', qty: D(5) } }));
    const [l] = r.lines;
    expect(l!.periodStart).toBe('2027-03-26');
    expect(l!.periodEnd).toBe('2027-06-30');
    expect(l!.remainingDays).toBe(97);
    expect(r.net.toFixed(2)).toBe('15945.21');
  });
  it('defaults qty to 1 and can extend beyond a full period', () => {
    const r = ok(calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: '2028-09-25' } }));
    expect(r.lines[0]!.factor.greaterThan(1)).toBe(true);
  });
  it('shortens the term as a credit, under the reduction policy', () => {
    const r = ok(calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: '2027-02-28' } }));
    expect(r.lines[0]!.remainingDays).toBe(25);
    expect(r.net.toFixed(2)).toBe('-821.92');
    expect(calculateProrata({ ...base, reductionPolicy: 'RENEWAL_ONLY', scenario: { kind: 'CO_TERM', newEndDate: '2027-02-28' } })).toEqual({ ok: false, reason: 'CREDIT_NOT_ALLOWED' });
    expect(calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: '2026-12-01' } })).toEqual({ ok: false, reason: 'INVALID_PERIOD' });
  });
  it('same end date is no change', () => {
    const r = ok(calculateProrata({ ...base, scenario: { kind: 'CO_TERM', newEndDate: base.periodEnd } }));
    expect(r.lines).toEqual([]);
    expect(r.net.toFixed(2)).toBe('0.00');
    expect(r.warnings).toEqual(['NO_CHANGE']);
  });
});

describe('rounding', () => {
  it('half-up versus half-even at the .005 boundary', () => {
    // 1.825 × 1 day / 365 = 0.005 exactly
    const input = { ...base, unitPrice: D('1.825'), effectiveDate: '2027-03-25', scenario: { kind: 'ADD' as const, qty: D(1) } };
    expect(ok(calculateProrata(input)).net.toFixed(3)).toBe('0.010');
    expect(ok(calculateProrata({ ...input, rounding: 'HALF_EVEN' })).net.toFixed(3)).toBe('0.000');
  });
});

describe('properties', () => {
  const dateArb = fc.date({ min: new Date('2024-01-01T00:00:00Z'), max: new Date('2032-12-31T00:00:00Z'), noInvalidDate: true })
    .map((d) => d.toISOString().slice(0, 10));

  it('add then reduce the same quantity on the same day nets to zero', () => {
    fc.assert(fc.property(
      dateArb, fc.integer({ min: 1, max: 36 }), fc.integer({ min: 0, max: 2000 }), fc.integer({ min: 1, max: 500 }), fc.integer({ min: 1, max: 10_000_000 }),
      (start, months, offset, qty, paise) => {
        const periodEnd = addDays(addMonths(start, months), -1);
        const total = daysBetween(start, addDays(periodEnd, 1));
        const effectiveDate = addDays(start, offset % total);
        const common = { ...base, unitPrice: new Decimal(paise).dividedBy(100), periodStart: start, periodEnd, effectiveDate };
        const add = ok(calculateProrata({ ...common, scenario: { kind: 'ADD', qty: D(qty) } }));
        const red = ok(calculateProrata({ ...common, scenario: { kind: 'REDUCE', qty: D(qty) } }));
        expect(add.net.plus(red.net).isZero()).toBe(true);
        expect(add.lines[0]!.factor.lessThanOrEqualTo(1)).toBe(true);
      },
    ));
  });

  it('a charge never exceeds the full-period price', () => {
    fc.assert(fc.property(dateArb, fc.integer({ min: 0, max: 400 }), fc.constantFrom('ACTUAL', 'FIXED_365', 'THIRTY_360' as const), (start, offset, dayCount) => {
      const periodEnd = addDays(addMonths(start, 12), -1);
      const effectiveDate = addDays(start, offset % daysBetween(start, addDays(periodEnd, 1)));
      const r = ok(calculateProrata({ ...base, periodStart: start, periodEnd, effectiveDate, dayCount: dayCount as ProrataInput['dayCount'] }));
      expect(r.net.lessThanOrEqualTo(60000)).toBe(true);
      expect(r.net.isNegative()).toBe(false);
    }));
  });
});

describe('dates', () => {
  it('month-end anchors', () => {
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-02-29', 1, 31)).toBe('2028-03-31');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
  });
  it('whole months', () => {
    expect(wholeMonthsBetween('2026-03-26', '2027-03-26')).toBe(12);
    expect(wholeMonthsBetween('2028-02-29', '2028-03-31')).toBe(1);
    expect(wholeMonthsBetween('2026-03-26', '2027-03-21')).toBeNull();
    expect(wholeMonthsBetween('2026-03-26', '2026-03-30')).toBeNull();
  });
  it('day counts', () => {
    expect(daysBetween('2026-12-16', '2027-03-26')).toBe(100);
    expect(daysBetween('2027-03-26', '2026-12-16')).toBe(-100);
    expect(days360('2026-01-31', '2026-03-31')).toBe(60);
    expect(days360('2028-02-29', '2028-03-01')).toBe(1);
    expect(days360('2028-02-28', '2028-02-29')).toBe(2);
    expect(compareDates('2027-01-01', '2026-12-31')).toBe(1);
    expect(compareDates('2026-12-31', '2026-12-31')).toBe(0);
  });
  it('calendar helpers and validation', () => {
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(daysInMonth(2027, 2)).toBe(28);
    expect(parseDate('2026-12-16')).toEqual({ y: 2026, m: 12, d: 16 });
    expect(() => parseDate('2026-02-30')).toThrow(RangeError);
    expect(() => parseDate('2026-13-01')).toThrow(RangeError);
    expect(() => parseDate('2026-00-01')).toThrow(RangeError);
    expect(() => parseDate('16-12-2026')).toThrow(RangeError);
  });
});
