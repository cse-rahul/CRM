import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@/lib/types';
import { GlobalSearch, groupHits } from './GlobalSearch';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const MODULES = [
  { module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' },
  { module: 'CONTACT', path: 'contacts', label: 'Contact', plural: 'Contacts' },
  { module: 'ACCOUNT', path: 'accounts', label: 'Account', plural: 'Accounts' },
];
const hit = (module: string, title: string, score = 1): SearchHit => ({ module: module as SearchHit['module'], recordId: title, title, subtitle: null, score });

describe('groupHits', () => {
  it('groups by module in sidebar order, best match first inside each', () => {
    const groups = groupHits([hit('ACCOUNT', 'Zoho Corp', 2), hit('LEAD', 'A', 0.5), hit('LEAD', 'B', 0.9)], ['LEAD', 'CONTACT', 'ACCOUNT']);
    expect(groups.map((g) => `${g.module}:${g.hits.map((h) => h.title).join(',')}`)).toEqual(['LEAD:B,A', 'ACCOUNT:Zoho Corp']);
  });
});

describe('GlobalSearch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows results under their module and narrows to one module on Show more', async () => {
    const queries: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'http://x');
      if (url.pathname.endsWith('/meta/modules')) return json(MODULES);
      queries.push(url.search);
      const leads = Array.from({ length: url.searchParams.get('modules') ? 7 : 5 }, (_, i) => hit('LEAD', `Zoho lead ${i + 1}`));
      return json({ items: [hit('ACCOUNT', 'Zoho Corp', 3), ...leads] });
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><GlobalSearch open onOpenChange={() => {}} /></MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByRole('combobox', { name: 'Search', hidden: true }), 'zoho');
    const leads = await screen.findByRole('group', { name: 'Leads', hidden: true });
    expect(within(leads).getAllByRole('option', { hidden: true })).toHaveLength(5);
    const groups = screen.getAllByRole('group', { hidden: true }).map((g) => g.getAttribute('aria-labelledby'));
    expect(groups.map((id) => document.getElementById(id!)!.textContent)).toEqual(['Leads', 'Accounts']);
    expect(queries.at(-1)).toContain('perModule=5');

    await userEvent.click(screen.getByRole('button', { name: 'Show more leads', hidden: true }));
    await waitFor(() => expect(queries.at(-1)).toContain('modules=LEAD'));
    expect(queries.at(-1)).toContain('perModule=25');
    expect(screen.getByLabelText('Search in', { selector: 'select' })).toHaveValue('LEAD');
  });
});
