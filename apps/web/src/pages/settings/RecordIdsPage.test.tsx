import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { prefixProblem, previewId, RecordIdsPage, type RecordIdSetting } from './RecordIdsPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const LEADS: RecordIdSetting = { module: 'LEAD', label: 'Lead', plural: 'Leads', prefix: 'LD-', padding: 6, nextNumber: 41, next: 'LD-000041', issued: 40 };
const ACCOUNTS: RecordIdSetting = { module: 'ACCOUNT', label: 'Account', plural: 'Accounts', prefix: 'AC-', padding: 6, nextNumber: 1, next: 'AC-000001', issued: 0 };

afterEach(() => vi.unstubAllGlobals());

describe('record ID helpers', () => {
  it('previews the next ID like the database writes it', () => {
    expect(previewId('ld-', 6, 41)).toBe('LD-000041');
    expect(previewId('LD-', 3, 12345)).toBe('LD-12345');
  });
  it('explains prefixes the server would refuse', () => {
    expect(prefixProblem('LD-')).toBeNull();
    expect(prefixProblem('L1')).toMatch(/End with a letter/);
    expect(prefixProblem('1L')).toMatch(/Start with a letter/);
    expect(prefixProblem('')).toMatch(/Give a prefix/);
  });
});

describe('RecordIdsPage', () => {
  it('saves a new prefix and number for one module, and blocks a prefix another module uses', async () => {
    const puts: { path: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/^.*\/api\/v1/, '');
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { prefix: string; padding: number; nextNumber?: number };
        puts.push({ path, body });
        return json(200, { ...LEADS, ...body, nextNumber: body.nextNumber ?? LEADS.nextNumber, next: previewId(body.prefix, body.padding, body.nextNumber ?? 41) });
      }
      return json(200, [LEADS, ACCOUNTS]);
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><ToastProvider><RecordIdsPage /></ToastProvider></MemoryRouter>
      </QueryClientProvider>,
    );
    const prefix = await screen.findByLabelText('Leads prefix');
    expect(screen.getByText('40 IDs given')).toBeInTheDocument();
    await userEvent.clear(prefix);
    await userEvent.type(prefix, 'ac-');
    expect(screen.getByText('Accounts use this prefix')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Save' })[0]).toBeDisabled();

    await userEvent.clear(prefix);
    await userEvent.type(prefix, 'lead/');
    await userEvent.selectOptions(screen.getByLabelText('Leads digits'), '4');
    const next = screen.getByLabelText('Leads next number');
    await userEvent.clear(next);
    await userEvent.type(next, '500');
    expect(screen.getByText('LEAD/0500')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]!);
    await waitFor(() => expect(puts).toEqual([{ path: '/admin/record-ids/LEAD', body: { prefix: 'LEAD/', padding: 4, nextNumber: 500 } }]));
  });
});
