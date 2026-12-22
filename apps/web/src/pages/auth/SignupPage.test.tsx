import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { AuthProvider } from '@/lib/auth';
import { passwordChecks, SignupPage } from './SignupPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ME = {
  id: 'u1', email: 'new@acme.in', name: 'Nia', totpEnabled: false, emailVerified: false,
  tenant: { id: 't', slug: 'acme', name: 'Acme', plan: 'TRIAL', trialEndsAt: '2027-01-01T00:00:00Z' },
  role: { id: 'r', name: 'Administrator', path: 'ceo' }, profile: { id: 'p', name: 'Administrator' },
  systemPermissions: [], actorType: 'USER', modules: {}, fieldAccess: {},
};

function setup(entry: string) {
  const posted: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/\?.*$/, '');
    if (path.endsWith('/auth/refresh')) return json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'x' });
    if (path.endsWith('/auth/providers')) return json(200, { providers: [{ id: 'microsoft', label: 'Microsoft' }], signupEnabled: true, trialDays: 14 });
    if (path.endsWith('/auth/signup')) { posted.push(JSON.parse(String(init!.body))); return json(201, { accessToken: 'tok', workspace: { slug: 'acme', name: 'Acme' } }); }
    if (path.endsWith('/auth/me')) return json(200, ME);
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <AuthProvider>
          <Routes>
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/" element={<p>Welcome home</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return posted;
}

describe('SignupPage', () => {
  afterEach(() => { vi.unstubAllGlobals(); setAccessToken(null); });

  it('applies the same password rule as the server', () => {
    expect(passwordChecks('short1A').every((c) => c.ok)).toBe(false);
    expect(passwordChecks('longenough1').every((c) => c.ok)).toBe(false);
    expect(passwordChecks('Longenough1').every((c) => c.ok)).toBe(true);
  });

  it('creates the workspace and lands on the dashboard', async () => {
    const posted = setup('/signup');
    await userEvent.type(await screen.findByLabelText(/Company name/), 'Acme Tech');
    await userEvent.type(screen.getByLabelText(/Work email/), 'new@acme.in');
    await userEvent.type(screen.getByLabelText(/^Password/), 'Str0ng-pass!');
    await userEvent.selectOptions(screen.getByLabelText('Team size'), '11-50');
    expect(screen.getByRole('button', { name: 'Create workspace' })).toBeDisabled(); // the mobile number is required
    await userEvent.type(screen.getByLabelText(/Mobile number/), '+91 98765 43210');
    expect(screen.getByRole('link', { name: /Sign up with Microsoft/ })).toHaveAttribute('href', '/api/v1/auth/oauth/microsoft/start?intent=signup');
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('Welcome home')).toBeInTheDocument();
    expect(posted[0]).toEqual({ company: 'Acme Tech', email: 'new@acme.in', password: 'Str0ng-pass!', phone: '+91 98765 43210', teamSize: '11-50' });
  });

  it('continues a social sign-up from its ticket without asking for a password', async () => {
    const payload = btoa(JSON.stringify({ email: 'nia@acme.in', name: 'Nia Rao', provider: 'google' })).replace(/=+$/, '');
    const posted = setup(`/signup?ticket=h.${payload}.s`);
    expect(await screen.findByText('nia@acme.in')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Password/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your name')).toHaveValue('Nia Rao');
    await userEvent.type(screen.getByLabelText(/Company name/), 'Acme Tech');
    await userEvent.type(screen.getByLabelText(/Mobile number/), '9876543210');
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('Welcome home')).toBeInTheDocument();
    expect(posted[0]).toMatchObject({ company: 'Acme Tech', name: 'Nia Rao', phone: '9876543210', ticket: `h.${payload}.s` });
    expect(posted[0]).not.toHaveProperty('password');
  });
});
