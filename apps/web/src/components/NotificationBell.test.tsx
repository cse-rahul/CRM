import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { NotificationBell } from './NotificationBell';

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

const items = [
  { id: 'n1', kind: 'REMINDER', title: 'Task reminder: Chase payment', body: 'Due 15 Jan 2027', module: 'TASK', recordId: 't1', path: '/tasks/t1', readAt: null, createdAt: new Date().toISOString() },
  { id: 'n2', kind: 'INVITED', title: 'Asha invited you to a meeting: Demo', body: null, module: 'MEETING', recordId: 'm1', path: '/meetings/m1', readAt: '2027-01-01T00:00:00Z', createdAt: new Date().toISOString() },
];

describe('NotificationBell', () => {
  it('shows the unread count, opens a notification and marks it read', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
      if (url.includes('/read')) return json(null, 204);
      return json({ items, unread: 1 });
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/']}>
          <ToastProvider>
            <Routes>
              <Route path="/" element={<NotificationBell />} />
              <Route path="/tasks/:id" element={<p>Task page</p>} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    await userEvent.click(bell);
    expect(screen.getByText('Asha invited you to a meeting: Demo')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Task reminder: Chase payment'));
    expect(await screen.findByText('Task page')).toBeInTheDocument();
    await waitFor(() => expect(calls).toContain('POST /api/v1/notifications/n1/read'));
  });
});
