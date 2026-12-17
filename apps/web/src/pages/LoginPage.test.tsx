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

function renderLogin() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/accounts" element={<p>Accounts home</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LoginPage', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    setAccessToken(null);
  });

  const bodyOf = (call: number) => JSON.parse(String(fetchMock.mock.calls[call]![1]!.body)) as Record<string, unknown>;

  it('asks for the authenticator code when the account has 2FA, then signs in', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'no session' })) // session restore
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'TOTP_REQUIRED', message: 'Enter the code' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'tok' }))
      .mockResolvedValueOnce(json(200, ME));

    renderLogin();
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'pw-123456789');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const code = await screen.findByLabelText('Authentication code');
    expect(bodyOf(1)).toMatchObject({ tenant: 'default', email: 'a@example.com' });
    expect(bodyOf(1)).not.toHaveProperty('totp');

    await userEvent.type(code, '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText('Accounts home')).toBeInTheDocument();
    expect(bodyOf(2)).toMatchObject({ email: 'a@example.com', password: 'pw-123456789', totp: '123456' });
  });

  it('shows the server message on wrong credentials', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'no session' }))
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Wrong email or password', requestId: 'req-1' }));

    renderLogin();
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password');
    expect(screen.getByRole('alert')).toHaveTextContent('req-1');
  });
});
