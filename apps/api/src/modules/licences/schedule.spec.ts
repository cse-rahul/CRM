import { billLine, termEndFor } from './schedule';

describe('billLine: monthly rate, part months by days in the month', () => {
  it('bills a whole annual period at the annual price', () => {
    const b = billLine({ termStart: '2026-03-26', termEnd: '2027-03-25', billingFrequency: 'Annual' }, '2026-03-26', '12000', '10')!;
    expect(b).toMatchObject({ periodEnd: '2027-03-25', months: 12, partMonths: [], amount: '120000.00', factor: '1' });
  });

  it('bills an annual add-on as whole months plus days of the purchase month', () => {
    const b = billLine({ termStart: '2026-03-26', termEnd: '2027-03-25', billingFrequency: 'Annual' }, '2026-12-16', '12000', '5')!;
    expect(b).toMatchObject({
      monthlyRate: '1000.00', months: 3, amount: '16612.90',
      partMonths: [{ from: '2026-12-16', to: '2026-12-25', days: 10, daysInMonth: 31 }],
    });
  });

  it('bills a monthly add-on for the days left in the month', () => {
    const b = billLine({ termStart: '2026-12-01', termEnd: '2027-11-30', billingFrequency: 'Monthly' }, '2026-12-16', '1000', '2')!;
    expect(b).toMatchObject({ periodEnd: '2026-12-31', months: 0, amount: '1032.26', partMonths: [{ days: 16, daysInMonth: 31 }] });
  });

  it('uses the days of February for a February purchase', () => {
    const b = billLine({ termStart: '2026-04-01', termEnd: '2027-03-31', billingFrequency: 'Annual' }, '2027-02-15', '1200', '1')!;
    // 15–28 Feb: 14/28 of ₹100, then March: ₹100.
    expect(b).toMatchObject({ months: 1, amount: '150.00', partMonths: [{ days: 14, daysInMonth: 28 }] });
  });

  it('bills a term that ends part-way through a month', () => {
    const b = billLine({ termStart: '2026-04-01', termEnd: '2026-06-15', billingFrequency: 'Annual' }, '2026-04-01', '1200', '1')!;
    // April and May whole, then 1–15 June: 15/30.
    expect(b).toMatchObject({ months: 2, amount: '250.00', partMonths: [{ from: '2026-06-01', to: '2026-06-15', days: 15, daysInMonth: 30 }] });
  });

  it('returns nothing outside the term', () => {
    expect(billLine({ termStart: '2026-04-01', termEnd: termEndFor('2026-04-01', 12), billingFrequency: 'Annual' }, '2027-04-01', '1', '1')).toBeNull();
  });
});
