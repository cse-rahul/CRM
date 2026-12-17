import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { AuthProvider } from '@/lib/auth';
import { LoginPage } from './LoginPage';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const ME = {
  id: 'u1', email: 'a@example.com', name: 'Asha', totpEnabled: true,
  role: { id: 'r', name: 'CEO', path: 'ceo' }, profile: { id: 'p', name: 'Administrator' },
  systemPermissions: [], actorType: 'USER', modules: {}, fieldAccess: {},
};

function renderLogin(entry = '/login') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<p>Dashboard home</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Answers by URL so the order of background requests (session restore, sign-in options) does not matter. */
function serve(handlers: Record<string, (body: Record<string, unknown>) => Response | Promise<Response>>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/\?.*$/, '');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ path, body });
    const h = handlers[path];
    return h ? h(body) : json(404, { statusCode: 404, code: 'NOT_FOUND', message: 'no handler' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

const noSession = () => json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'no session' });
const providers = () => json(200, { providers: [{ id: 'google', label: 'Google' }, { id: 'zoho', label: 'Zoho' }], signupEnabled: true, trialDays: 14 });

describe('LoginPage', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccessToken(null);
  });

  it('asks for the authenticator code when the account has 2FA, then signs in without naming a workspace', async () => {
    const logins: Record<string, unknown>[] = [];
    const calls = serve({
      '/api/v1/auth/refresh': noSession,
      '/api/v1/auth/providers': providers,
      '/api/v1/auth/login': (b) => {
        logins.push(b);
        return b.totp ? json(200, { accessToken: 'tok' }) : json(401, { statusCode: 401, code: 'TOTP_REQUIRED', message: 'Enter the code' });
      },
      '/api/v1/auth/me': () => json(200, ME),
    });

    renderLogin();
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'pw-123456789');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const code = await screen.findByLabelText('Authentication code');
    expect(logins[0]).toEqual({ email: 'a@example.com', password: 'pw-123456789' });

    await userEvent.type(code, '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText('Dashboard home')).toBeInTheDocument();
    expect(logins[1]).toMatchObject({ email: 'a@example.com', password: 'pw-123456789', totp: '123456' });
    expect(calls.some((c) => c.path === '/api/v1/auth/providers')).toBe(true);
  });

  it('offers the configured social sign-in buttons', async () => {
    serve({ '/api/v1/auth/refresh': noSession, '/api/v1/auth/providers': providers });
    renderLogin();
    const google = await screen.findByRole('link', { name: /Continue with Google/ });
    expect(google).toHaveAttribute('href', '/api/v1/auth/oauth/google/start?intent=login');
    expect(screen.getByRole('link', { name: /Continue with Zoho/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Microsoft/ })).not.toBeInTheDocument();
  });

  it('lets someone in several workspaces pick one', async () => {
    const logins: Record<string, unknown>[] = [];
    serve({
      '/api/v1/auth/refresh': noSession,
      '/api/v1/auth/providers': providers,
      '/api/v1/auth/login': (b) => {
        logins.push(b);
        return b.tenant ? json(200, { accessToken: 'tok' })
          : json(409, { statusCode: 409, code: 'CHOOSE_WORKSPACE', message: 'Choose one', details: { workspaces: [{ slug: 'acme', name: 'Acme' }, { slug: 'globex', name: 'Globex' }] } });
      },
      '/api/v1/auth/me': () => json(200, ME),
    });
    renderLogin();
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'pw-123456789');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: /Globex/ }));
    expect(await screen.findByText('Dashboard home')).toBeInTheDocument();
    expect(logins[1]).toMatchObject({ tenant: 'globex', email: 'a@example.com' });
  });

  it('shows the server message on wrong credentials, and errors passed back from a social sign-in', async () => {
    serve({
      '/api/v1/auth/refresh': noSession,
      '/api/v1/auth/providers': providers,
      '/api/v1/auth/login': () => json(401, { statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Wrong email or password', requestId: 'req-1' }),
    });
    renderLogin('/login?error=Google%20said%20no');
    expect(await screen.findByText('Google said no')).toBeInTheDocument();
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password');
    expect(screen.getByRole('alert')).toHaveTextContent('req-1');
  });
});
