import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addSerials, duplicates, parseSerials, serialRange } from '@/lib/serials';
import { SerialEntry } from './SerialEntry';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('parseSerials', () => {
  it('reads an Excel column, commas, spaces, tabs and semicolons alike', () => {
    expect(parseSerials('SN1\r\nSN2\nSN3\t SN4, SN5;SN6  ,\n')).toEqual(['SN1', 'SN2', 'SN3', 'SN4', 'SN5', 'SN6']);
    expect(parseSerials('  ')).toEqual([]);
  });
  it('adds without repeating, and finds repeats', () => {
    expect(addSerials(['A', 'B'], 'B C\nA D')).toEqual(['A', 'B', 'C', 'D']);
    expect([...duplicates(['A', 'B', 'A', 'C', 'B', 'A'])]).toEqual(['A', 'B']);
  });
  it('expands a range, keeping zero padding', () => {
    expect(serialRange('SN0098', 'SN0102')).toEqual(['SN0098', 'SN0099', 'SN0100', 'SN0101', 'SN0102']);
    expect(serialRange('X-9', 'X-11')).toEqual(['X-9', 'X-10', 'X-11']);
    expect(serialRange('A1', 'B5')).toBeNull();
    expect(serialRange('SN5', 'SN1')).toBeNull();
    expect(serialRange('SN', 'SN')).toBeNull();
  });
});

function Harness({ mode, count, onQty }: { mode: 'new' | 'pick'; count: number; onQty?: (n: number) => void }) {
  const [v, setV] = useState<string[]>([]);
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SerialEntry mode={mode} productId="p1" warehouseId="w1" count={count} value={v} onChange={setV} onUseCount={onQty} />
      <output data-testid="value">{v.join('|')}</output>
    </QueryClientProvider>
  );
}

describe('SerialEntry', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('turns a paste into serial numbers and flags repeats and ones already on record', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('/inventory/serials/check')) return json({ taken: [{ serialNumber: 'SN3', status: 'Delivered' }] });
      return json([]);
    }));
    const onQty = vi.fn();
    render(<Harness mode="new" count={5} onQty={onQty} />);
    const box = screen.getByLabelText('Serial numbers');
    fireEvent.paste(box, { clipboardData: { getData: () => 'SN1\nSN2\nSN3\nSN1' } });
    expect(screen.getByTestId('value')).toHaveTextContent('SN1|SN2|SN3');
    expect(screen.getByText('3 of 5')).toBeInTheDocument();
    expect(await screen.findByText(/Already on record for this product: SN3/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove the ones in red' }));
    expect(screen.getByTestId('value')).toHaveTextContent(/^SN1\|SN2$/);
    await userEvent.click(screen.getByRole('button', { name: 'Set quantity to 2' }));
    expect(onQty).toHaveBeenCalledWith(2);
  });

  it('adds a typed or scanned serial on Enter, and a range', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => json({ taken: [] })));
    render(<Harness mode="new" count={4} />);
    await userEvent.type(screen.getByLabelText('Serial numbers'), 'AB-01{Enter}');
    await userEvent.click(screen.getByRole('button', { name: /Add a range/ }));
    await userEvent.type(screen.getByLabelText('First serial number'), 'AB-02');
    await userEvent.type(screen.getByLabelText('Last serial number'), 'AB-04');
    await userEvent.click(screen.getByRole('button', { name: 'Add 3' }));
    expect(screen.getByTestId('value')).toHaveTextContent('AB-01|AB-02|AB-03|AB-04');
  });

  const g = (id: string, number: string, date: string, forOrder = false) => ({
    goodsReceipt: { id, number }, purchaseOrder: { id: 'po-' + id, number: 'PO-' + id }, receivedDate: date, vendor: 'Karnataka Distributors', warehouse: 'Main', warehouseId: 'w1', forOrder,
  });
  const STOCK = [
    { id: '1', serialNumber: 'S1', ...g('g1', 'GRN-1', '2026-11-01') },
    { id: '2', serialNumber: 'S2', ...g('g1', 'GRN-1', '2026-11-01') },
    { id: '3', serialNumber: 'S3', ...g('g2', 'GRN-2', '2026-12-01', true) },
    { id: '4', serialNumber: 'S4', ...g('g2', 'GRN-2', '2026-12-01', true) },
    { id: '5', serialNumber: 'S5', ...g('g2', 'GRN-2', '2026-12-01', true) },
  ];

  it('picks by paste and marks the ones not in stock', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => json(STOCK)));
    render(<Harness mode="pick" count={3} />);
    await screen.findByText('GRN GRN-1');
    fireEvent.paste(screen.getByLabelText('Serial numbers'), { clipboardData: { getData: () => 'S2, S9' } });
    expect(screen.getByText(/Not in stock in this warehouse: S9/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove the ones in red' }));
    expect(screen.getByTestId('value')).toHaveTextContent(/^S2$/);
  });

  it('auto-picks oldest first, or the serials bought for this order, grouped by goods receipt', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(STOCK));
    vi.stubGlobal('fetch', fetchMock);
    render(<Harness mode="pick" count={3} />);
    await screen.findByText('GRN GRN-2');
    expect(screen.getAllByText('For this order')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Oldest first \(FIFO\) · 3/ }));
    expect(screen.getByTestId('value')).toHaveTextContent('S1|S2|S3');
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await userEvent.click(screen.getByRole('button', { name: /Bought for this order · 3/ }));
    expect(screen.getByTestId('value')).toHaveTextContent('S3|S4|S5');
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    // A receipt's serials together, up to the quantity.
    const grn1 = screen.getByRole('region', { name: 'GRN GRN-1' });
    await userEvent.click(within(grn1).getByRole('button', { name: 'Add all' }));
    expect(screen.getByTestId('value')).toHaveTextContent('S1|S2');
    expect(within(grn1).getByText('0 of 2 free')).toBeInTheDocument();
  });

  it('leaves out serials picked on another line', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => json(STOCK)));
    const [v, setV] = [[] as string[], vi.fn()];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SerialEntry mode="pick" productId="p1" count={2} value={v} onChange={setV} exclude={['S1', 'S2']} />
      </QueryClientProvider>,
    );
    await screen.findByText('GRN GRN-2');
    expect(screen.queryByText('GRN GRN-1')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Oldest first \(FIFO\) · 2/ }));
    expect(setV).toHaveBeenCalledWith(['S3', 'S4']);
  });
});
