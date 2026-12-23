import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { CloudTenantSelect, type CloudTenant } from './cloudTenants';

const tenant = (over: Partial<CloudTenant>): CloudTenant => ({
  id: 't1', accountId: 'end', provider: 'Microsoft', name: null, directoryId: null, primaryDomain: 'contoso.onmicrosoft.com', customDomains: [], notes: null, isActive: true, ...over,
});

function mount(ui: React.ReactElement) {
  return render(<QueryClientProvider client={new QueryClient()}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
}

afterEach(() => vi.restoreAllMocks());

describe('CloudTenantSelect', () => {
  it("lists the end customer's tenants and picks the only one", async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([tenant({})]), { status: 200, headers: { 'content-type': 'application/json' } }));
    const onChange = vi.fn();
    mount(<CloudTenantSelect control={{ id: 'x' }} value={null} onChange={onChange} accountId="partner" endCustomerId="end" />);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('t1'));
    expect(String(fetchSpy.mock.calls[0]![0])).toContain('accountId=end');
    expect(String(fetchSpy.mock.calls[0]![0])).not.toContain('partner');
  });

  it('drops a tenant of another customer and asks for the account first', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([tenant({ id: 't2' }), tenant({ id: 't3', primaryDomain: 'b.onmicrosoft.com' })]), { status: 200, headers: { 'content-type': 'application/json' } }));
    const onChange = vi.fn();
    mount(<CloudTenantSelect control={{ id: 'x' }} value="gone" onChange={onChange} accountId="acc" />);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
    expect(onChange).not.toHaveBeenCalledWith('t2');
    mount(<CloudTenantSelect control={{ id: 'y' }} value={null} onChange={vi.fn()} />);
    expect(screen.getByPlaceholderText('Choose the account first')).toBeDisabled();
  });
});
