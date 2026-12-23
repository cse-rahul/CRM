import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { VisitsReportPage, type VisitReport } from './VisitsReportPage';

let canExport = true;
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ can: (_m: string, a: string) => a !== 'export' || canExport }) }));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const esha = { id: 'u1', name: 'Esha Exec', role: { name: 'Sales' } };
const REPORT: VisitReport = {
  from: '2026-12-23', to: '2026-12-23', users: [esha],
  visits: [{
    id: 'm1', day: '2026-12-23', startsAt: '2026-12-23T05:30:00Z', title: 'Payment', status: 'Held', type: 'Field visit', purpose: 'Payment Follow-up',
    outcome: 'Cheque on Friday', nextAction: null, followUpDate: null, user: esha, customer: { kind: 'account', id: 'a1', name: 'Pune Traders' }, contact: null,
  }],
  people: [{ user: esha, visits: 1, customers: 1, held: 1 }], purposes: [{ purpose: 'Payment Follow-up', count: 1 }],
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/reports/visits?from=2026-12-23&to=2026-12-23']}><ToastProvider><VisitsReportPage /></ToastProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => { vi.unstubAllGlobals(); canExport = true; });

describe('VisitsReportPage', () => {
  it('exports the shown visits as Excel', async () => {
    const urls: string[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/export')) return new Response(new Blob(['x']), { status: 200 });
      return json(REPORT);
    }));
    mount();
    expect(await screen.findByText('Pune Traders')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Excel/ }));
    await waitFor(() => expect(urls.some((u) => u.includes('/reports/visits/export?from=2026-12-23&to=2026-12-23&format=xlsx'))).toBe(true));
  });

  it('has no export for someone who may not export meetings', async () => {
    canExport = false;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => json(REPORT)));
    mount();
    expect(await screen.findByText('Pune Traders')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
  });
});
