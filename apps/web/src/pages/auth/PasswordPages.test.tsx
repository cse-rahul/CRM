import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResetPasswordPage } from './PasswordPages';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(entry: string, providers: { id: string; label: string }[]) {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    const path = String(input).replace(/\?.*$/, '');
    if (path.endsWith('/auth/providers')) return json(200, { providers, signupEnabled: true, trialDays: 14 });
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes><Route path="/reset-password" element={<ResetPasswordPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Accept your invitation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('offers Continue with Google besides choosing a password', async () => {
    setup('/reset-password?invite=1&token=t', [{ id: 'google', label: 'Google' }]);
    const google = await screen.findByRole('link', { name: /Continue with Google/ });
    expect(google).toHaveAttribute('href', '/api/v1/auth/oauth/google/start?intent=login&next=%2F');
    expect(screen.getByText(/this invitation was sent to/)).toBeInTheDocument();
    expect(screen.getByText('or choose a password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join workspace' })).toBeInTheDocument();
  });

  it('shows only the password form when no provider is set up', async () => {
    setup('/reset-password?invite=1&token=t', []);
    expect(await screen.findByRole('button', { name: 'Join workspace' })).toBeInTheDocument();
    expect(screen.queryByText(/this invitation was sent to/)).toBeNull();
    vi.unstubAllGlobals();
  });
});
