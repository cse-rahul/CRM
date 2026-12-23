import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { TargetsPage, type TargetBoard } from './TargetsPage';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ hasSystem: () => false, can: () => true }) }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const months = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'].map((m, i) => ({
  start: `${i < 9 ? 2026 : 2027}-${String(((3 + i) % 12) + 1).padStart(2, '0')}-01`, label: `${m} ${i < 9 ? 2026 : 2027}`,
}));
const quarters = [0, 3, 6, 9].map((i, q) => ({ start: months[i]!.start, label: `Q${q + 1}` }));
const cell = (p: { start: string; label: string }, target: string | null, achieved = '0.00') => ({ ...p, target, achieved, percent: target ? Math.round((Number(achieved) / Number(target)) * 1000) / 10 : null });
const BOARD: TargetBoard = {
  fy: 2026, label: 'FY 2026-27', basis: 'TAXABLE', canManage: true, today: '2026-12-23', months, quarters,
  users: [{
    user: { id: 'u1', name: 'Esha Exec', role: 'Sales' },
    months: months.map((p) => cell(p, p.start === '2026-12-01' ? '100000.00' : null, p.start === '2026-12-01' ? '50000.00' : '0.00')),
    quarters: quarters.map((p) => ({ ...cell(p, p.start === '2026-10-01' ? '100000.00' : null, p.start === '2026-10-01' ? '50000.00' : '0.00'), ownTarget: false })),
    year: { target: '100000.00', achieved: '50000.00', percent: 50 },
  }],
  totals: { target: '100000.00', achieved: '50000.00', percent: 50 },
};

afterEach(() => vi.unstubAllGlobals());

describe('TargetsPage', () => {
  it('shows achievement against target and saves only the targets changed', async () => {
    const puts: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return json(200, { saved: 2 }); }
      return json(200, BOARD);
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><ToastProvider><TargetsPage /></ToastProvider></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Esha Exec')).toBeInTheDocument();
    expect(screen.getAllByText('50%').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /set targets/i }));
    fireEvent.change(screen.getByLabelText('Esha Exec target Jan 2027'), { target: { value: '120000' } });
    fireEvent.change(screen.getByLabelText('Esha Exec target Dec 2026'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save targets/i }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      targets: expect.arrayContaining([
        { userId: 'u1', periodType: 'Month', periodStart: '2027-01-01', amount: '120000' },
        { userId: 'u1', periodType: 'Month', periodStart: '2026-12-01', amount: null },
      ]),
    });
    expect((puts[0] as { targets: unknown[] }).targets).toHaveLength(2);
  });
});
