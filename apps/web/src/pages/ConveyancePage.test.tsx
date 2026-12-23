import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { ConveyancePage, type Claim, type Mine } from './ConveyancePage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const LINE = { fieldDayId: 'd1', day: '2026-12-22', vehicle: 'Two-wheeler', km: '9.50', rate: '5.00', amount: '47.50', manual: false, manualReason: null };
const MINE: Mine = {
  from: '2026-12-01', to: '2026-12-23', rates: { 'Two-wheeler': '5.00', 'Four-wheeler': '12.00', 'Public transport': '0.00', 'Company vehicle': '0.00' },
  canSetRates: false, isAdmin: false, unclaimed: { lines: [LINE], totalKm: '9.50', amount: '47.50' }, claims: [],
};
const CLAIM: Claim = {
  id: 'c1', user: { id: 'u2', name: 'Esha Exec', role: 'Sales' }, from: '2026-12-22', to: '2026-12-22', status: 'Submitted', lines: [LINE],
  totalKm: '9.50', amount: '47.50', notes: null, submittedAt: '2026-12-23T05:00:00Z', decidedBy: null, decidedAt: null, decisionNote: null,
  paidBy: null, paidAt: null, paymentReference: null, canDecide: true, canPay: false, canWithdraw: false,
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ToastProvider><ConveyancePage /></ToastProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('ConveyancePage', () => {
  it('submits the unclaimed days of the period', async () => {
    const posts: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return json(201, { ...CLAIM, canDecide: false }); }
      if (url.includes('/conveyance/claims')) return json(200, { claims: [] });
      return json(200, MINE);
    }));
    mount();
    expect(await screen.findByText('₹5.00/km')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Submit claim' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.url).toMatch(/\/conveyance\/claims$/);
    expect(posts[0]!.body).toMatchObject({ notes: null });
  });

  it('needs a reason to reject a team claim', async () => {
    const posts: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return json(200, { ...CLAIM, status: 'Rejected', canDecide: false }); }
      if (url.includes('/conveyance/claims')) return json(200, { claims: [CLAIM] });
      return json(200, MINE);
    }));
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: /Team claims/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Reject/ }));
    const confirm = screen.getAllByRole('button', { name: 'Reject', hidden: true }).at(-1)!;
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'No odometer photo' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.url).toMatch(/\/conveyance\/claims\/c1\/reject$/);
    expect(posts[0]!.body).toEqual({ note: 'No odometer photo' });
  });
});
