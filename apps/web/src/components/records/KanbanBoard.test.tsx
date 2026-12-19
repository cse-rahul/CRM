import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import type { ModuleMeta } from '@/lib/types';
import { KanbanBoard } from './KanbanBoard';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const META = {
  module: 'INVOICE', path: 'invoices', label: 'Invoice', plural: 'Invoices', titleFields: ['number'],
  fields: [
    { name: 'number', label: 'Number', type: 'text' },
    { name: 'status', label: 'Status', type: 'picklist', options: ['Draft', 'Issued', 'Paid', 'Cancelled'], readOnly: true },
    { name: 'grandTotal', label: 'Grand total', type: 'currency' },
    { name: 'dueDate', label: 'Due date', type: 'date' },
  ],
  customFields: [], features: { kanban: 'status' }, can: { edit: true },
} as unknown as ModuleMeta;
const ROWS = [
  { id: 'i1', number: 'INV-1', status: 'Draft', grandTotal: '1180.00', version: 1, account: { id: 'a', name: 'Pune Traders' } },
  { id: 'i2', number: 'INV-2', status: 'Issued', grandTotal: '2360.00', version: 3, account: { id: 'a', name: 'Pune Traders' } },
];

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }

function setup() {
  const calls: { method: string; path: string }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') { calls.push({ method, path }); return json(200, {}); }
    return json(200, { items: ROWS, total: 2 });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/invoices']}>
        <ToastProvider>
          <Routes><Route path="*" element={<><KanbanBoard meta={META} conditions={[]} /><Where /></>} /></Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('status board', () => {
  it('shows a column per status with its cards and total', async () => {
    setup();
    const draft = await screen.findByRole('region', { name: 'Draft' });
    expect(await within(draft).findByText('INV-1')).toBeInTheDocument();
    expect(within(draft).getByText('₹1,180.00', { selector: 'p' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Issued' })).getByText('INV-2')).toBeInTheDocument();
  });

  it('runs the payment step when an issued invoice is dropped on Paid', async () => {
    const calls = setup();
    const card = (await screen.findByText('INV-2')).closest('article')!;
    fireEvent.dragStart(card, { dataTransfer: { effectAllowed: '' } });
    fireEvent.dragOver(screen.getByRole('region', { name: 'Paid' }));
    fireEvent.drop(screen.getByRole('region', { name: 'Paid' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/invoices/i2/confirm-payment' }]));
  });

  it('opens the invoice to issue it, and offers only moves it can make', async () => {
    const calls = setup();
    const move = await screen.findByLabelText('Move INV-1');
    expect(within(move).getAllByRole('option').map((o) => o.textContent)).toEqual(['Move to…', 'Issued', 'Cancelled']);
    await userEvent.selectOptions(move, 'Issued');
    expect(screen.getByTestId('where')).toHaveTextContent('/invoices/i1?action=issue');
    expect(calls).toEqual([]);
  });
});
