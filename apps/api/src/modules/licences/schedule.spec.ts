import { billLine, termEndFor } from './schedule';

describe('billLine: calendar days left in the billing period', () => {
  it('bills a whole annual period at the annual price', () => {
    const b = billLine({ termStart: '2026-03-26', termEnd: '2027-03-25', billingFrequency: 'Annual' }, '2026-03-26', '12000', '10')!;
    expect(b).toMatchObject({ periodEnd: '2027-03-25', days: 365, periodDays: 365, perUnit: '12000.00', amount: '120000.00', factor: '1' });
  });

  it('prices the design example: ₹12,000 a year, 5 added on 18 Dec 2026 to a 1 Apr 2026 term', () => {
    const b = billLine({ termStart: '2026-04-01', termEnd: '2027-03-31', billingFrequency: 'Annual' }, '2026-12-18', '12000', '5')!;
    // 104/365 days: round per licence (3419.18), then × 5.
    expect(b).toMatchObject({ days: 104, periodDays: 365, perUnit: '3419.18', amount: '17095.90' });
  });

  it('bills an annual add-on for the days left in the year', () => {
    const b = billLine({ termStart: '2026-03-26', termEnd: '2027-03-25', billingFrequency: 'Annual' }, '2026-12-16', '12000', '5')!;
    expect(b).toMatchObject({ periodStart: '2026-03-26', periodEnd: '2027-03-25', days: 100, periodDays: 365, perUnit: '3287.67', amount: '16438.35' });
  });

  it('bills a monthly add-on for the days left in the month', () => {
    const b = billLine({ termStart: '2026-12-01', termEnd: '2027-11-30', billingFrequency: 'Monthly' }, '2026-12-16', '1000', '2')!;
    expect(b).toMatchObject({ periodEnd: '2026-12-31', days: 16, periodDays: 31, perUnit: '516.13', amount: '1032.26' });
  });

  it('counts the days of the whole year, whatever month the purchase falls in', () => {
    const b = billLine({ termStart: '2026-04-01', termEnd: '2027-03-31', billingFrequency: 'Annual' }, '2027-02-15', '1200', '1')!;
    // 15 Feb to 31 Mar: 45 of 365 days.
    expect(b).toMatchObject({ days: 45, periodDays: 365, amount: '147.95' });
  });

  it('bills a term that ends part-way through a year against the full year', () => {
    const b = billLine({ termStart: '2026-04-01', termEnd: '2026-06-15', billingFrequency: 'Annual' }, '2026-04-01', '1200', '1')!;
    expect(b).toMatchObject({ periodEnd: '2026-06-15', days: 76, periodDays: 365, amount: '249.86' });
  });

  it('returns nothing outside the term', () => {
    expect(billLine({ termStart: '2026-04-01', termEnd: termEndFor('2026-04-01', 12), billingFrequency: 'Annual' }, '2027-04-01', '1', '1')).toBeNull();
  });
});
