import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VendorDashboard, type VendorReport, type VendorRow } from './VendorDashboard';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const row = (vendorId: string, name: string, sales: string, margin: string, pct: string): VendorRow => ({
  vendorId, name, purchases: '1000.00', purchaseOrders: 2, openPurchaseOrders: 1, sales, units: '3', cost: '500.00', margin, marginPercent: pct,
  costEstimated: false, topProducts: [{ productId: `${vendorId}-p`, name: `${name} widget`, sales, units: '3' }],
});
const REPORT: VendorReport = {
  from: '2026-12-01', to: '2026-12-31', period: 'thisMonth', sees: { purchases: true, sales: true },
  totals: { purchases: '2000.00', sales: '3000.00', cost: '1000.00', margin: '2000.00' },
  vendors: [row('v1', 'HP India', '2000.00', '1500.00', '75.0'), row('v2', 'Dell India', '1000.00', '500.00', '50.0')],
};

afterEach(() => vi.unstubAllGlobals());

describe('VendorDashboard', () => {
  it('shows the vendor picked in the dropdown, with its months', async () => {
    const trends: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/trend')) {
        const id = new URL(url, 'http://x').searchParams.get('vendorId')!;
        trends.push(id);
        return json({ vendorId: id, months: [{ start: '2026-12-01', label: 'Dec 26', purchases: '1000.00', sales: id === 'v1' ? '2000.00' : '1000.00', margin: '0.00', marginPercent: null }] });
      }
      return json(REPORT);
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><VendorDashboard /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('75.0% of sales')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v2' } });
    expect(await screen.findByText('50.0% of sales')).toBeInTheDocument();
    expect(screen.getByText('Dell India widget')).toBeInTheDocument();
    await waitFor(() => expect(trends).toEqual(['v1', 'v2']));
  });
});
