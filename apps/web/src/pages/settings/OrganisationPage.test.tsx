import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { setAccessToken } from '@/lib/api';
import { AuthProvider } from '@/lib/auth';
import { OrganisationPage } from './OrganisationPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ORG = { id: 't', slug: 'acme', name: 'Acme', logoUrl: null, maxLogoBytes: 512 * 1024 };

function setup() {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/\?.*$/, '');
    const method = init?.method ?? 'GET';
    if (path.endsWith('/auth/refresh')) return json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'x' });
    if (path.endsWith('/admin/organisation') && method === 'GET') return json(200, ORG);
    if (path.endsWith('/admin/subscription-settings') || path.endsWith('/admin/inventory-settings')) {
      if (method === 'GET') return json(200, path.endsWith('/admin/inventory-settings') ? { stockOutOn: 'DELIVERY' } : { seatApplyOn: 'INVOICE_ISSUED' });
      const body = JSON.parse(String(init!.body));
      calls.push({ method, path, body });
      return json(200, body);
    }
    if (path.includes('/admin/organisation')) {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      return json(200, method === 'PUT' ? { ...ORG, logoUrl: '/api/v1/branding/t/logo?v=1' } : { ...ORG, ...body });
    }
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <AuthProvider><ToastProvider><OrganisationPage /></ToastProvider></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

describe('OrganisationPage', () => {
  afterEach(() => { vi.unstubAllGlobals(); setAccessToken(null); });

  it('chooses when licences reach a customer subscription', async () => {
    const calls = setup();
    const select = await screen.findByLabelText('Apply licences when');
    await waitFor(() => expect(select).toHaveValue('INVOICE_ISSUED'));
    await userEvent.selectOptions(select, 'PAYMENT_CONFIRMED');
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/v1/admin/subscription-settings', body: { seatApplyOn: 'PAYMENT_CONFIRMED' } }]));
    await waitFor(() => expect(select).toHaveValue('PAYMENT_CONFIRMED'));
  });

  it('chooses when goods leave stock: on delivery or when the invoice is issued', async () => {
    const calls = setup();
    const select = await screen.findByLabelText('Take goods out of stock when');
    await waitFor(() => expect(select).toHaveValue('DELIVERY'));
    await userEvent.selectOptions(select, 'INVOICE');
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/v1/admin/inventory-settings', body: { stockOutOn: 'INVOICE' } }]));
    await waitFor(() => expect(select).toHaveValue('INVOICE'));
  });

  it('renames the organisation', async () => {
    const calls = setup();
    const input = await screen.findByLabelText('Organisation name');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'Acme Infotech');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/v1/admin/organisation', body: { name: 'Acme Infotech' } }]));
  });

  it('uploads a PNG and refuses an SVG before sending it', async () => {
    const calls = setup();
    const user = userEvent.setup({ applyAccept: false });
    const file = await screen.findByLabelText('Logo file');
    await user.upload(file, new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }));
    expect(screen.getByRole('alert')).toHaveTextContent('PNG, JPG or WebP');
    expect(calls).toHaveLength(0);
    await user.upload(file, new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' }));
    await waitFor(() => expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/v1/admin/organisation/logo' }));
    expect(String(calls[0]!.body!.dataUrl)).toMatch(/^data:image\/png;base64,/);
  });
});
