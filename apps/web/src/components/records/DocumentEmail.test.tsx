import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { EmailsPanel, SendEmailDialog } from './DocumentEmail';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const DRAFT = {
  to: ['ravi@pune.example'], cc: [], subject: 'Quotation QT/1 from Acme', message: 'Dear Ravi,\n\nPlease find attached.', replyTo: 'esha@acme.in',
  attachment: { filename: 'QT-1.pdf' }, missingEmail: false,
};

function setup(ui: React.ReactNode, routes: Record<string, (body: Record<string, unknown>) => Response>) {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(/\?.*$/, '').replace(/^.*\/api\/v1/, '');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const method = init?.method ?? 'GET';
    calls.push({ method, path, body });
    return routes[`${method} ${path}`]?.(body) ?? json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('SendEmailDialog', () => {
  it('starts from the draft, takes more recipients as chips, and sends', async () => {
    const onClose = vi.fn();
    const calls = setup(<SendEmailDialog open onClose={onClose} path="quotes" id="q1" label="Quote" />, {
      'GET /quotes/q1/email-draft': () => json(200, DRAFT),
      'POST /quotes/q1/email': () => json(201, { status: 'SENT', revision: 2, markedSent: true }),
    });
    expect(await screen.findByText('ravi@pune.example')).toBeInTheDocument();
    expect(screen.getByLabelText(/Subject/)).toHaveValue('Quotation QT/1 from Acme');
    expect(screen.getByText(/Replies go to esha@acme.in/)).toBeInTheDocument();

    const to = screen.getByLabelText(/^To/);
    await userEvent.type(to, 'wrong{enter}');
    expect(screen.getByText('Not an email address')).toBeInTheDocument();
    await userEvent.clear(to);
    await userEvent.type(to, 'Accounts@Pune.example,');
    expect(screen.getByText('accounts@pune.example')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cc', hidden: true }));
    await userEvent.type(screen.getByLabelText('Cc'), 'boss@pune.example{enter}');

    await userEvent.click(screen.getByRole('button', { name: /Send/, hidden: true }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      to: ['ravi@pune.example', 'accounts@pune.example'], cc: ['boss@pune.example'], subject: DRAFT.subject, message: DRAFT.message,
    });
    expect(await screen.findByText(/Quote sent to ravi@pune.example, accounts@pune.example \(version 2\)/)).toBeInTheDocument();
  });

  it('warns when there is no address on file, and cannot send without one', async () => {
    setup(<SendEmailDialog open onClose={() => {}} path="invoices" id="i1" label="Invoice" />, {
      'GET /invoices/i1/email-draft': () => json(200, { ...DRAFT, to: [], missingEmail: true }),
    });
    expect(await screen.findByText('No email address on file')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send/, hidden: true })).toBeDisabled();
  });
});

describe('EmailsPanel', () => {
  it('lists sent emails and opens one to show the message and attachment', async () => {
    setup(<EmailsPanel path="quotes" id="q1" />, {
      'GET /quotes/q1/emails': () => json(200, { items: [{
        id: 'e1', toAddresses: ['ravi@pune.example'], ccAddresses: [], subject: 'Quotation QT/1', body: 'Hello Ravi', status: 'LOGGED',
        attachments: [{ filename: 'QT-1-v1.pdf', size: 4096 }], quoteRevision: 1, sentAt: new Date().toISOString(), sentBy: { id: 'u1', name: 'Esha Exec' },
      }] }),
    });
    expect(await screen.findByText('Quotation QT/1')).toBeInTheDocument();
    expect(screen.getByText('Not delivered (no mail server)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Quotation QT\/1/ }));
    expect(screen.getByText('Hello Ravi')).toBeInTheDocument();
    expect(screen.getByText(/QT-1-v1.pdf · 4 KB/)).toBeInTheDocument();
  });
});
