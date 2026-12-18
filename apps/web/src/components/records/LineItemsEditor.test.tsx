import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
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

describe('isFieldVisible', () => {
  const stock = { visibleWhen: { field: 'category', in: ['Hardware'] } };
  it('shows stock fields for hardware only, using the default category on a new product', () => {
    expect(isFieldVisible(stock, { category: 'Hardware' })).toBe(true);
    expect(isFieldVisible(stock, { category: 'Software' })).toBe(false);
    expect(isFieldVisible(stock, {}, [{ name: 'category', defaultValue: 'Hardware' }])).toBe(true);
    expect(isFieldVisible({}, {})).toBe(true);
  });
});
