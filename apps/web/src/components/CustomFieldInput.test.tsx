import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CustomField } from '@/lib/types';
import { CustomFieldInput, formatCustomValue } from './CustomFieldInput';

const base: CustomField = { id: '1', apiName: 'f', label: 'F', type: 'TEXT', required: false, unique: false, options: null, sortOrder: 0, readOnly: false };

function Harness({ field, initial, spy }: { field: CustomField; initial?: unknown; spy: (v: unknown) => void }) {
  const [value, setValue] = useState<unknown>(initial);
  return (
    <>
      <label htmlFor="f">F</label>
      <CustomFieldInput field={field} value={value} control={{ id: 'f' }} onChange={(v) => { setValue(v); spy(v); }} />
    </>
  );
}

describe('CustomFieldInput', () => {
  it('keeps amounts as strings and clears to null', async () => {
    const spy = vi.fn();
    render(<Harness field={{ ...base, type: 'CURRENCY' }} spy={spy} />);
    const input = screen.getByLabelText('F');
    await userEvent.type(input, '1500.50');
    expect(spy).toHaveBeenLastCalledWith('1500.50');
    await userEvent.clear(input);
    expect(spy).toHaveBeenLastCalledWith(null);
  });

  it('offers picklist values', async () => {
    const spy = vi.fn();
    render(<Harness field={{ ...base, type: 'PICKLIST', options: { values: ['SMB', 'Enterprise'] } }} spy={spy} />);
    await userEvent.selectOptions(screen.getByLabelText('F'), 'Enterprise');
    expect(spy).toHaveBeenLastCalledWith('Enterprise');
  });

  it('toggles multi-select values and sends null when none are left', async () => {
    const spy = vi.fn();
    render(<Harness field={{ ...base, type: 'MULTI_PICKLIST', options: { values: ['A', 'B'] } }} spy={spy} />);
    await userEvent.click(screen.getByLabelText('A'));
    await userEvent.click(screen.getByLabelText('B'));
    expect(spy).toHaveBeenLastCalledWith(['A', 'B']);
    await userEvent.click(screen.getByLabelText('A'));
    await userEvent.click(screen.getByLabelText('B'));
    expect(spy).toHaveBeenLastCalledWith(null);
  });

  it('sends booleans', async () => {
    const spy = vi.fn();
    render(<Harness field={{ ...base, type: 'BOOLEAN' }} spy={spy} />);
    await userEvent.click(screen.getByLabelText('Yes'));
    expect(spy).toHaveBeenLastCalledWith(true);
  });

  it('disables read-only and formula fields', () => {
    render(<Harness field={{ ...base, type: 'FORMULA', readOnly: true }} initial="120.00" spy={vi.fn()} />);
    expect(screen.getByLabelText('F')).toBeDisabled();
    expect(screen.getByLabelText('F')).toHaveValue('120.00');
  });

  it('formats stored values for display', () => {
    expect(formatCustomValue({ type: 'BOOLEAN' }, false)).toBe('No');
    expect(formatCustomValue({ type: 'MULTI_PICKLIST' }, ['A', 'B'])).toBe('A, B');
    expect(formatCustomValue({ type: 'DATE' }, '2027-01-05')).toBe('05 Jan 2027');
    expect(formatCustomValue({ type: 'TEXT' }, null)).toBe('—');
  });
});
