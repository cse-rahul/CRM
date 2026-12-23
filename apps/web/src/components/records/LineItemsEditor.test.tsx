import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { isFieldVisible } from '@/lib/fields';
import type { DocLine } from '@/lib/types';
import { LineItemsEditor } from './LineItemsEditor';

const line: DocLine = {
  id: 'l1', productId: 'p1', description: 'M365 Business Standard', isService: true, quantity: '10', unitPrice: '28800.00',
  discountPercent: '0', taxRate: '18', billingTerm: 'Annual',
  product: { id: 'p1', name: 'M365', category: 'Software', billingType: 'Recurring', priceMonthly: '3000.00', priceQuarterly: '2700.00', priceAnnual: '2400.00' },
};

function Harness({ onLines }: { onLines: (l: DocLine[]) => void }) {
  const [lines, setLines] = useState([line]);
  return <LineItemsEditor lines={lines} onChange={(l) => { setLines(l); onLines(l); }} tax={{}} />;
}

describe('LineItemsEditor billing term', () => {
  it('prices each term from the price book: the monthly rate × the months in one period', async () => {
    let latest: DocLine[] = [];
    render(<QueryClientProvider client={new QueryClient()}><Harness onLines={(l) => { latest = l; }} /></QueryClientProvider>);
    expect(screen.getByText('per year')).toBeInTheDocument();
    const term = screen.getByLabelText('Line 1 billing term');
    // Only the terms the product has a price for.
    expect([...term.querySelectorAll('option')].map((o) => o.value)).toEqual(['Monthly', 'Quarterly', 'Annual']);
    await userEvent.selectOptions(term, 'Monthly');
    expect(latest[0]).toMatchObject({ billingTerm: 'Monthly', unitPrice: '3000.00', termEnd: null });
    expect(screen.getByText('per month')).toBeInTheDocument();
    await userEvent.selectOptions(term, 'Quarterly');
    expect(latest[0]).toMatchObject({ billingTerm: 'Quarterly', unitPrice: '8100.00' });
    expect(screen.getByText('per quarter')).toBeInTheDocument();
    await userEvent.selectOptions(term, 'Annual');
    expect(latest[0]).toMatchObject({ billingTerm: 'Annual', unitPrice: '28800.00' });
  });
});

describe('LineItemsEditor on an invoice of a sales order', () => {
  it('keeps the order line as it is except the quantity, and adds no lines', () => {
    const onChange = (l: DocLine[]) => { latest = l; };
    let latest: DocLine[] = [];
    render(<QueryClientProvider client={new QueryClient()}><LineItemsEditor fromOrder lines={[{ ...line, orderLineId: 'o1' }]} onChange={onChange} tax={{}} /></QueryClientProvider>);
    for (const f of ['price', 'discount', 'GST rate', 'description', 'billing term']) expect(screen.getByLabelText(`Line 1 ${f}`)).toBeDisabled();
    expect(screen.queryByRole('button', { name: /add line/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove line 1' })).toBeEnabled();
    const qty = screen.getByLabelText('Line 1 quantity');
    fireEvent.change(qty, { target: { value: '4' } });
    expect(latest[0]).toMatchObject({ quantity: '4', orderLineId: 'o1' });
  });
});

describe('isFieldVisible', () => {
  const stock = { visibleWhen: { field: 'category', in: ['Hardware'] } };
  it('shows stock fields for hardware only, using the default category on a new product', () => {
    expect(isFieldVisible(stock, { category: 'Hardware' })).toBe(true);
    expect(isFieldVisible(stock, { category: 'Software' })).toBe(false);
    expect(isFieldVisible(stock, {}, [{ name: 'category', defaultValue: 'Hardware' }])).toBe(true);
    expect(isFieldVisible({}, {})).toBe(true);
  });
});
