import { describe, expect, it } from 'vitest';
import { formatCalendarDate, formatDateTime, inr, stateName, timeAgo, unitName } from './format';
import { toApiName } from './utils';

describe('format', () => {
  it('formats rupees in the Indian grouping', () => {
    expect(inr('123456.5')).toContain('1,23,456.50');
    expect(inr(null)).toBe('—');
  });

  it('shows timestamps in IST', () => {
    // 18:30 UTC is midnight in India.
    expect(formatDateTime('2026-03-31T18:30:00Z')).toMatch(/01 Apr 2026/);
  });

  it('keeps calendar dates as they are', () => {
    expect(formatCalendarDate('2027-03-31')).toBe('31 Mar 2027');
  });

  it('names GST states', () => {
    expect(stateName('27')).toBe('Maharashtra');
    expect(stateName(null)).toBe('—');
  });

  it('describes relative time', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(timeAgo('2026-12-16T11:59:30Z', now)).toBe('just now');
    expect(timeAgo('2026-12-16T09:00:00Z', now)).toBe('3 hours ago');
  });

  it('derives api names from labels', () => {
    expect(toApiName('Billing Email')).toBe('billing_email');
    expect(toApiName('  2024 Revenue (₹) ')).toBe('f_2024_revenue');
  });
});

describe('inrCompact', () => {
  it('shortens amounts the Indian way', async () => {
    const { inrCompact } = await import('./format');
    expect(inrCompact('950')).toBe('₹950');
    expect(inrCompact('12500')).toBe('₹12.5K');
    expect(inrCompact('420000')).toBe('₹4.2L');
    expect(inrCompact(13000000)).toBe('₹1.3Cr');
    expect(inrCompact('-250000')).toBe('-₹2.5L');
  });
});

describe('unitName', () => {
  it('shows a unit name and hides a bare number', () => {
    expect(unitName('Nos')).toBe('Nos');
    expect(unitName('1')).toBe('');
    expect(unitName(' 5 ')).toBe('');
    expect(unitName(null)).toBe('');
  });
});
