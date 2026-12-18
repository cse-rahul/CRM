import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import type { ModuleMeta } from '@/lib/types';
import { BulkDeleteButton } from './BulkDelete';

const meta = { module: 'INVOICE', path: 'invoices', label: 'Invoice', plural: 'Invoices', can: { delete: true } } as unknown as ModuleMeta;
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('BulkDeleteButton', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('deletes each selected record and lists the ones refused', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      calls.push(`${init?.method} ${path}`);
      if (path.endsWith('/invoices/b')) return json(409, { statusCode: 409, code: 'CONFLICT', message: 'Issued invoice INV-2 cannot be deleted' });
      return json(204, null);
    }));
    const done = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <BulkDeleteButton meta={meta} ids={['a', 'b', 'c']} titleOf={(id) => `INV-${id}`} onDone={done} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete 3' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete', hidden: true }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls.sort()).toEqual(['DELETE /api/v1/invoices/a', 'DELETE /api/v1/invoices/b', 'DELETE /api/v1/invoices/c']);
    expect(done.mock.calls[0]![0].sort()).toEqual(['a', 'c']);
    expect(await screen.findByText(/Issued invoice INV-2 cannot be deleted/)).toBeInTheDocument();
    expect(screen.getByText('INV-b')).toBeInTheDocument();
  });
});
