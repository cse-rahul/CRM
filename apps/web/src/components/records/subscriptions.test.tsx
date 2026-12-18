import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { UpsellDialog, type Preview, type Subscription } from './subscriptions';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const SUB: Subscription = {
  id: 'sub-1', name: 'Nimit Cloud', product: { id: 'p1', name: 'Nimit Cloud' }, billingCycle: 'ANNUAL', unitPrice: '12000.00', discountPercent: '0',
  seats: 18, pendingSeats: 0, startDate: '2026-04-01', endDate: '2027-03-31', status: 'ACTIVE', changes: [],
};
/** The worked example: 5 users on 18-Dec-2026, 104 of 365 days. The server does the maths; the dialog only shows it. */
const PREVIEW: Preview = {
  seats: 5, billingCycle: 'ANNUAL', listPrice: '12000.00', perUserPrice: '3419.18', effectiveDate: '2026-12-18', periodStart: '2026-04-01', periodEnd: '2027-03-31',
  endDate: '2027-03-31', remainingDays: 104, cycleDays: 365, description: 'Add-on 5 users, 18-Dec-2026 to 31-Mar-2027 (104/365 days)', discountPercent: '0',
  subtotal: '17095.90', discount: '0.00', taxable: '17095.90', cgst: '1538.63', sgst: '1538.63', igst: '0.00', gst: '3077.26', total: '20173.16', taxMode: 'INTRA',
  subscription: { id: 'sub-1', name: 'Nimit Cloud', seats: 18, endDate: '2027-03-31', newSeats: 23 },
};

function setup() {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/\?.*$/, '');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    posts.push({ path, body });
    if (path.endsWith('/deals/d1/upsell/preview')) return json(200, PREVIEW);
    if (path.endsWith('/deals/d1/upsell')) return json(201, { deal: { id: 'd2' }, quote: { id: 'q2' }, replayed: false });
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/deals/d1']}>
        <ToastProvider>
          <Routes>
            <Route path="/deals/d1" element={<UpsellDialog dealId="d1" subscriptions={[SUB]} onClose={() => {}} />} />
            <Route path="/quotes/:id" element={<p>Quote page</p>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return posts;
}

describe('UpsellDialog', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the price the server works out and creates the deal once', async () => {
    const posts = setup();
    const user = userEvent.setup();
    const seats = await screen.findByLabelText(/Users to add/);
    await user.clear(seats);
    await user.type(seats, '5');
    const date = screen.getByLabelText(/Effective date/);
    await user.clear(date);
    await user.type(date, '2026-12-18');

    expect(await screen.findByText(/104\/365 days =/)).toBeInTheDocument();
    expect(screen.getAllByText(/3,419\.18/).length).toBeGreaterThan(0);
    expect(screen.getByText(/20,173\.16/)).toBeInTheDocument();
    await waitFor(() => expect(posts.at(-1)).toEqual({ path: '/api/v1/deals/d1/upsell/preview', body: { subscriptionId: 'sub-1', seats: 5, effectiveDate: '2026-12-18' } }));

    const create = screen.getByRole('button', { name: 'Create deal and quote', hidden: true });
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    expect(await screen.findByText('Quote page')).toBeInTheDocument();
    const created = posts.filter((p) => p.path.endsWith('/deals/d1/upsell'));
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toMatchObject({ subscriptionId: 'sub-1', seats: 5, effectiveDate: '2026-12-18' });
    expect(typeof created[0]!.body.requestKey).toBe('string');
  });
});
