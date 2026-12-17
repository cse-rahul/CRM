import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { isFieldVisible } from '@/lib/fields';
import type { DocLine } from '@/lib/types';
import { LineItemsEditor } from './LineItemsEditor';

const line: DocLine = {
  id: 'l1', productId: 'p1', description: 'M365 Business Standard', isService: true, quantity: '10', unitPrice: '12000.00',
  discountPercent: '0', taxRate: '18', billingTerm: 'Annual',
  product: { id: 'p1', name: 'M365', category: 'Software', billingType: 'Recurring', monthlyPrice: '1100.00', annualPrice: '12000.00' },
};

function Harness({ onLines }: { onLines: (l: DocLine[]) => void }) {
  const [lines, setLines] = useState([line]);
  return <LineItemsEditor lines={lines} onChange={(l) => { setLines(l); onLines(l); }} tax={{}} />;
}

describe('LineItemsEditor billing term', () => {
  it('switches a software line to monthly and takes the monthly price', async () => {
    let latest: DocLine[] = [];
    render(<QueryClientProvider client={new QueryClient()}><Harness onLines={(l) => { latest = l; }} /></QueryClientProvider>);
    expect(screen.getByText('per year')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Line 1 billing term'), 'Monthly');
    expect(latest[0]).toMatchObject({ billingTerm: 'Monthly', unitPrice: '1100.00', termEnd: null });
    expect(screen.getByText('per month')).toBeInTheDocument();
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
