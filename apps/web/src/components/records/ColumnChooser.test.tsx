import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import type { ModuleMeta } from '@/lib/types';
import { ColumnChooser, moveItem, useListColumns, type ListColumns } from './ColumnChooser';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const field = (name: string, label: string, list = false, type = 'text') => ({ name, label, type, list, sortable: true });
const META = {
  module: 'LEAD', path: 'leads',
  fields: [field('lastName', 'Last name', true), field('email', 'Email', true), field('company', 'Company'), field('description', 'Description', false, 'textarea')],
  customFields: [{ apiName: 'region', label: 'Region' }],
} as unknown as ModuleMeta;

function Harness() {
  const { columns, data } = useListColumns(META);
  return (
    <>
      <p data-testid="order">{columns.map((c) => c.label).join(',')}</p>
      <ColumnChooser meta={META} data={data} />
    </>
  );
}

function setup(state: Partial<ListColumns> = {}) {
  let current: ListColumns = { columns: ['lastName', 'email'], source: 'system', defaultColumns: ['lastName', 'email'], hasOrgDefault: false, canManageDefault: false, ...state };
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = init?.body ? JSON.parse(String(init.body)) as { columns: string[]; scope: string } : undefined;
      calls.push({ method, path, body });
      if (method === 'PUT' && body) current = body.scope === 'org' ? { ...current, defaultColumns: body.columns, hasOrgDefault: true } : { ...current, columns: body.columns, source: 'user' };
      if (method === 'DELETE' && path.endsWith('scope=org')) current = { ...current, defaultColumns: ['lastName', 'email'], hasOrgDefault: false };
      else if (method === 'DELETE') current = { ...current, columns: current.defaultColumns, source: current.hasOrgDefault ? 'org' : 'system' };
    }
    return json(200, current);
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><Harness /></ToastProvider>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe('moveItem', () => {
  it('moves an item to another place', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});

describe('ColumnChooser', () => {
  it('shows, hides, orders and saves the user’s own columns', async () => {
    const calls = setup();
    await waitFor(() => expect(screen.getByTestId('order')).toHaveTextContent('Last name,Email'));
    await userEvent.click(screen.getByRole('button', { name: 'Columns' }));
    const hidden = screen.getByRole('list', { name: 'Hidden columns' });
    expect(within(hidden).queryByText('Description')).not.toBeInTheDocument(); // a text area does not fit a cell
    await userEvent.click(within(hidden).getByRole('button', { name: 'Show Region' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move Region up' }));
    await userEvent.click(screen.getByRole('button', { name: 'Hide Last name' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/meta/modules/LEAD/list-columns', body: { columns: ['customFields.region', 'email'], scope: 'me' } });
    await waitFor(() => expect(screen.getByTestId('order')).toHaveTextContent('Region,Email'));
  });

  it('reorders by dragging', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Columns' }));
    const rows = within(screen.getByRole('list', { name: 'Shown columns' })).getAllByRole('listitem');
    fireEvent.dragStart(rows[1]!, { dataTransfer: { setData: () => undefined, effectAllowed: 'move' } });
    fireEvent.dragOver(rows[0]!, { clientY: 0 });
    fireEvent.drop(rows[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ columns: ['email', 'lastName'], scope: 'me' }));
  });

  it('lets those who manage settings save and clear everyone’s default, and a user go back to it', async () => {
    const calls = setup({ source: 'user', columns: ['email'], canManageDefault: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Columns' }));
    expect(screen.getByText('Your own columns')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save as default' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Clear default' }));
    await userEvent.click(screen.getByRole('button', { name: /Use the default/ }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ['PUT', '/meta/modules/LEAD/list-columns'], ['DELETE', '/meta/modules/LEAD/list-columns?scope=org'], ['DELETE', '/meta/modules/LEAD/list-columns?scope=me'],
    ]);
    expect(calls[0]?.body).toEqual({ columns: ['email'], scope: 'org' });
  });

  it('moves a choice this browser kept to the server once', async () => {
    localStorage.setItem('crm.columns.LEAD', JSON.stringify(['company', 'gone', 'email']));
    const calls = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ columns: ['company', 'email'] });
    expect(localStorage.getItem('crm.columns.LEAD')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('order')).toHaveTextContent('Company,Email'));
  });
});
