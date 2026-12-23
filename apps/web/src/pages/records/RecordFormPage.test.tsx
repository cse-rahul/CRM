import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { setAccessToken } from '@/lib/api';
import { AuthProvider, useAuth } from '@/lib/auth';
import { applyDraft, partyFields, RecordFormPage } from './RecordFormPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ME = {
  id: 'u-admin', email: 'admin@example.test', name: 'Asha Admin', totpEnabled: true, role: { id: 'r', name: 'CEO', path: 'ceo' }, profile: { id: 'p', name: 'Administrator' },
  systemPermissions: [], actorType: 'USER', modules: { LEAD: { view: true, create: true, edit: true, delete: true } }, fieldAccess: {},
};
const LEAD_META = {
  module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads', titleFields: ['lastName'], sections: ['Lead'], defaultSort: '-createdAt',
  fields: [
    { name: 'lastName', label: 'Last name', type: 'text', required: true, section: 'Lead' },
    { name: 'ownerId', label: 'Owner', type: 'lookup', lookup: { module: 'USER', relation: 'owner' }, section: 'Lead' },
  ],
  customFields: [], related: [], features: {}, can: { view: true, create: true, edit: true, delete: true },
};

/** The app renders forms only once the user is signed in. */
function SignedIn() {
  const { user } = useAuth();
  return user ? <RecordFormPage /> : null;
}

describe('RecordFormPage owner', () => {
  afterEach(() => { vi.unstubAllGlobals(); setAccessToken(null); });

  it('starts a new record owned by the signed-in user', async () => {
    let sent: Record<string, unknown> | undefined;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      if (path.endsWith('/auth/refresh')) return json(200, { accessToken: 't' });
      if (path.endsWith('/auth/me')) return json(200, ME);
      if (path.endsWith('/meta/modules')) return json(200, [{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/meta/modules/LEAD')) return json(200, LEAD_META);
      if (path.endsWith('/leads') && init?.method === 'POST') {
        sent = JSON.parse(String(init.body));
        return json(201, { id: 'l1', version: 1, ...sent });
      }
      return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/leads/new']}>
          <AuthProvider><ToastProvider>
            <Routes><Route path="/:modulePath/new" element={<SignedIn />} /><Route path="*" element={<p>saved</p>} /></Routes>
          </ToastProvider></AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Asha Admin')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Last name/), 'Shah');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toMatchObject({ lastName: 'Shah', ownerId: 'u-admin' }));
  });
});

describe('applyDraft (a quote started from a deal)', () => {
  const meta = {
    ...LEAD_META, module: 'QUOTE',
    fields: [
      { name: 'subject', label: 'Subject', type: 'text', section: 'Details' },
      { name: 'status', label: 'Status', type: 'picklist', section: 'Details', defaultValue: 'Draft' },
      { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section: 'Details' },
      { name: 'number', label: 'Quote number', type: 'text', readOnly: true, section: 'Details' },
    ],
  } as unknown as Parameters<typeof applyDraft>[0];

  it('fills this module’s writable fields from the draft and keeps the rest', () => {
    const out = applyDraft(meta, { subject: null, status: 'Draft', dealId: 'd1', number: null },
      { id: 'd1', version: 1, subject: 'Pune Traders M365', dealId: 'd1', number: 'Q-9', name: 'not a quote field', status: '', customFields: { x: 1 } });
    expect(out).toEqual({ subject: 'Pune Traders M365', status: 'Draft', dealId: 'd1', number: null });
  });
});

describe('RecordFormPage field errors', () => {
  afterEach(() => { vi.unstubAllGlobals(); setAccessToken(null); });

  it('shows each problem under its field, focuses the first and clears it on edit', async () => {
    const meta = {
      ...LEAD_META,
      fields: [
        ...LEAD_META.fields,
        { name: 'website', label: 'Website', type: 'url', section: 'Lead' },
        { name: 'email', label: 'Email', type: 'email', section: 'Lead' },
      ],
    };
    let sent: Record<string, unknown> | undefined;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      if (path.endsWith('/auth/refresh')) return json(200, { accessToken: 't' });
      if (path.endsWith('/auth/me')) return json(200, ME);
      if (path.endsWith('/meta/modules')) return json(200, [{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/meta/modules/LEAD')) return json(200, meta);
      if (path.endsWith('/leads') && init?.method === 'POST') {
        sent = JSON.parse(String(init.body));
        return json(400, { statusCode: 400, code: 'DUPLICATE_VALUE', message: 'Another record already has this Email', details: [{ path: 'email', message: 'Another record already has this Email' }] });
      }
      return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/leads/new']}>
          <AuthProvider><ToastProvider>
            <Routes><Route path="/:modulePath/new" element={<SignedIn />} /></Routes>
          </ToastProvider></AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Asha Admin')).toBeInTheDocument();
    const lastName = screen.getByLabelText(/Last name/);
    const website = screen.getByLabelText('Website');
    await userEvent.type(website, 'not a site');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Last name is required')).toBeInTheDocument();
    expect(screen.getByText('Enter a web address like www.example.com')).toBeInTheDocument();
    expect(screen.getByText('Please fix the 2 highlighted fields.')).toBeInTheDocument();
    await waitFor(() => expect(lastName).toHaveFocus());
    expect(lastName).toHaveAttribute('aria-invalid', 'true');

    await userEvent.type(lastName, 'Shah');
    expect(screen.queryByText('Last name is required')).not.toBeInTheDocument();
    await userEvent.clear(website);
    await userEvent.type(website, 'www.shah.in');
    await userEvent.type(screen.getByLabelText('Email'), 'a@shah.in');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Another record already has this Email')).toBeInTheDocument();
    expect(sent).toMatchObject({ lastName: 'Shah', website: 'www.shah.in', email: 'a@shah.in' });
    await waitFor(() => expect(screen.getByLabelText('Email')).toHaveFocus());
  });
});

describe('partyFields (bill to or ship to a company)', () => {
  const endCo = {
    id: 'a2', version: 1, gstin: '29AAPFU0939F1ZV', billingStateCode: '29',
    billingAddress: { line1: '5 MG Road', city: 'Bengaluru', stateCode: '29', pincode: '560001', country: 'IN' },
    shippingAddress: null,
  };
  const form = { customerGstin: null, billingStateCode: '27', shippingStateCode: '27', billingAddress: {}, shippingAddress: {} };

  it("takes the company's GSTIN, state and address for billing", () => {
    const out = partyFields('billTo', endCo, form);
    expect(out).toMatchObject({ customerGstin: '29AAPFU0939F1ZV', billingStateCode: '29', billingAddress: { line1: '5 MG Road', city: 'Bengaluru' } });
    expect(out).not.toHaveProperty('shippingAddress');
  });

  it('ships to its billing address when it has no shipping address, and leaves the GSTIN alone', () => {
    const out = partyFields('shipTo', endCo, form);
    expect(out).toMatchObject({ shippingStateCode: '29', shippingAddress: { line1: '5 MG Road' } });
    expect(out).not.toHaveProperty('customerGstin');
  });
});
