import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { coverageText, coverEnd, CoverageFields, type Coverage } from './coverage';

function Harness({ onValue, months = 36 }: { onValue: (c: Coverage) => void; months?: number }) {
  const [v, setV] = useState<Coverage>({ coverageType: null, coverageStart: null, coverageEnd: null });
  return <CoverageFields label="Line 1" value={v} warrantyMonths={months} onChange={(c) => { setV(c); onValue(c); }} />;
}

describe('coverage', () => {
  it('ends a cover the day before the same date months later, also at month ends', () => {
    expect(coverEnd('2026-12-20', 36)).toBe('2029-12-19');
    expect(coverEnd('2027-01-01', 12)).toBe('2027-12-31');
    expect(coverEnd('2027-01-31', 1)).toBe('2027-02-27');
    expect(coverEnd('2028-02-29', 12)).toBe('2029-02-27');
  });

  it('fills the warranty end from the product, and keeps an end typed by hand', () => {
    let latest: Coverage | null = null;
    render(<Harness onValue={(c) => { latest = c; }} />);
    fireEvent.change(screen.getByLabelText('Line 1 coverage'), { target: { value: 'Warranty' } });
    fireEvent.change(screen.getByLabelText('Line 1 coverage start'), { target: { value: '2026-12-20' } });
    expect(latest).toEqual({ coverageType: 'Warranty', coverageStart: '2026-12-20', coverageEnd: '2029-12-19' });
    fireEvent.change(screen.getByLabelText('Line 1 coverage start'), { target: { value: '2027-01-05' } });
    expect(latest!.coverageEnd).toBe('2030-01-04');
    fireEvent.change(screen.getByLabelText('Line 1 coverage end'), { target: { value: '2028-06-30' } });
    fireEvent.change(screen.getByLabelText('Line 1 coverage start'), { target: { value: '2027-01-10' } });
    expect(latest).toEqual({ coverageType: 'Warranty', coverageStart: '2027-01-10', coverageEnd: '2028-06-30' });
    fireEvent.change(screen.getByLabelText('Line 1 coverage'), { target: { value: '' } });
    expect(latest).toEqual({ coverageType: null, coverageStart: null, coverageEnd: null });
    expect(screen.queryByLabelText('Line 1 coverage start')).not.toBeInTheDocument();
  });

  it('describes a cover for the invoice and its timeline', () => {
    expect(coverageText({ coverageType: 'AMC', coverageStart: null, coverageEnd: null })).toBe('AMC, dates pending');
    expect(coverageText({ coverageType: null })).toBeNull();
  });
});
