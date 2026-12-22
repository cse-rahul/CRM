import { lastDays, nextDays, periodRange, istToday } from './date-range';

// Wednesday 22 Jan 2026, 20:00 UTC = Thursday 23 Jan 01:30 in India.
const now = new Date('2026-01-22T20:00:00Z');

describe('relative date ranges (India time)', () => {
  it('uses the India calendar day', () => {
    expect(istToday(now)).toBe('2026-01-23');
    expect(periodRange('today', now)).toEqual({ from: '2026-01-23', to: '2026-01-24' });
    expect(periodRange('yesterday', now)).toEqual({ from: '2026-01-22', to: '2026-01-23' });
    expect(periodRange('tomorrow', now)).toEqual({ from: '2026-01-24', to: '2026-01-25' });
  });

  it('starts weeks on Monday', () => {
    expect(periodRange('thisWeek', now)).toEqual({ from: '2026-01-19', to: '2026-01-26' });
    expect(periodRange('lastWeek', now)).toEqual({ from: '2026-01-12', to: '2026-01-19' });
    expect(periodRange('nextWeek', now)).toEqual({ from: '2026-01-26', to: '2026-02-02' });
  });

  it('crosses year ends for months and quarters', () => {
    expect(periodRange('thisMonth', now)).toEqual({ from: '2026-01-01', to: '2026-02-01' });
    expect(periodRange('lastMonth', now)).toEqual({ from: '2025-12-01', to: '2026-01-01' });
    expect(periodRange('thisQuarter', now)).toEqual({ from: '2026-01-01', to: '2026-04-01' });
    expect(periodRange('lastQuarter', now)).toEqual({ from: '2025-10-01', to: '2026-01-01' });
    expect(periodRange('lastYear', now)).toEqual({ from: '2025-01-01', to: '2026-01-01' });
  });

  it('runs financial years April to March', () => {
    expect(periodRange('thisFinancialYear', now)).toEqual({ from: '2025-04-01', to: '2026-04-01' });
    expect(periodRange('lastFinancialYear', now)).toEqual({ from: '2024-04-01', to: '2025-04-01' });
    expect(periodRange('thisFinancialYear', new Date('2026-04-01T00:00:00+05:30'))).toEqual({ from: '2026-04-01', to: '2027-04-01' });
  });

  it('counts today in the last and next n days', () => {
    expect(lastDays(7, now)).toEqual({ from: '2026-01-17', to: '2026-01-24' });
    expect(nextDays(7, now)).toEqual({ from: '2026-01-23', to: '2026-01-30' });
  });
});
