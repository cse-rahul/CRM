import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { ConversionMappingPage, matchByName, type ConversionPath } from './ConversionMappingPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const ACCOUNT: ConversionPath = {
  source: 'LEAD', target: 'ACCOUNT', sourceLabel: 'Lead', targetLabel: 'Account',
  sourceFields: [
    { key: 'rating', label: 'Rating', kind: 'picklist' },
    { key: 'email', label: 'Email', kind: 'email' },
    { key: 'customFields.region', label: 'Region', kind: 'picklist' },
    { key: 'customFields.budget', label: 'Budget', kind: 'decimal' },
  ],
  targetFields: [
    { key: 'region', label: 'Region', type: 'PICKLIST', required: true, accepts: ['picklist', 'text'] },
    { key: 'spend', label: 'Expected spend', type: 'CURRENCY', required: false, accepts: ['number', 'decimal'] },
  ],
  mappings: [],
  system: [{ from: 'Company', to: 'Account name', note: 'Company, or the lead name when there is none' }, { from: 'Phone', to: 'Phone' }],
};
const INVOICE: ConversionPath = {
  ...ACCOUNT, source: 'QUOTE', target: 'INVOICE', sourceLabel: 'Quote', targetLabel: 'Invoice', targetFields: [], mappings: [],
  system: [{ from: 'Line items', to: 'Line items', note: 'Line items with price, discount, tax, billing term and service dates' }],
};

function setup() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    if (method === 'PUT') {
      const body = JSON.parse(String(init!.body)) as { fields: { from: string; to: string }[] };
      calls.push({ method, path, body });
      return json(200, { ...ACCOUNT, mappings: body.fields });
    }
    return json(200, [ACCOUNT, INVOICE]);
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ToastProvider><ConversionMappingPage /></ToastProvider></MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('matchByName', () => {
  it('maps unmapped targets to a fitting source field of the same name, keeping existing choices', () => {
    expect(matchByName(ACCOUNT, {})).toEqual({ region: 'customFields.region' });
    expect(matchByName(ACCOUNT, { region: 'rating' })).toEqual({ region: 'rating' });
  });
});

describe('ConversionMappingPage', () => {
  it('offers only fields of a matching type, flags required ones, and saves the mapping', async () => {
    const calls = setup();
    const region = await screen.findByLabelText('Region: filled from');
    const options = within(region).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['— Not mapped —', 'Rating', 'Region']); // no email, no budget
    expect(screen.getByText('Required, not mapped')).toBeInTheDocument();
    expect(screen.getByText('Company, or the lead name when there is none')).toBeInTheDocument();

    await userEvent.selectOptions(region, 'rating');
    await userEvent.selectOptions(screen.getByLabelText('Expected spend: filled from'), 'customFields.budget');
    expect(screen.queryByText('Required, not mapped')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PUT', path: '/admin/conversion-mappings/LEAD/ACCOUNT', body: { fields: [{ from: 'rating', to: 'region' }, { from: 'customFields.budget', to: 'spend' }] } });
  });

  it('shows what a document conversion carries itself, and where to add custom fields', async () => {
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: /Quote.*Invoice/ }));
    expect(screen.getByText('No custom fields on invoices yet')).toBeInTheDocument();
    expect(screen.getByText(/billing term and service dates/)).toBeInTheDocument();
  });
});
