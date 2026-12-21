import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { nextHour, safeReturnTo } from '@/pages/records/RecordFormPage';
import type { FieldMeta, RecordRow } from '@/lib/types';

const r = (o: object) => o as unknown as RecordRow;
import { activityNewParams, isOpenMeeting, isOverdue, LinkPicker, NotesPanel } from './activities';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ToastProvider>{ui}</ToastProvider></MemoryRouter>
  </QueryClientProvider>,
);
afterEach(() => vi.unstubAllGlobals());

const lookup = (name: string, label: string, module: string, relation: string): FieldMeta => ({
  name, label, type: 'lookup', section: 'Related to', required: false, readOnly: false, list: false, filterable: true, sortable: false,
  group: 'what', lookup: { module, path: module.toLowerCase() + 's', relation },
});

describe('activity helpers', () => {
  it('returns only to pages of this app after saving', () => {
    expect(safeReturnTo('/deals/d1?tab=activities')).toBe('/deals/d1?tab=activities');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'deals/d1', '', null]) expect(safeReturnTo(bad)).toBeNull();
  });

  it('starts a task linked to the record, carrying its contact or account', () => {
    const deal = { id: 'd1', contactId: 'c1', contact: { id: 'c1', name: 'Iyer' }, accountId: 'a1', account: { id: 'a1', name: 'Acme' } } as unknown as RecordRow;
    expect(Object.fromEntries(new URLSearchParams(activityNewParams('dealId', deal, 'Big deal'))))
      .toEqual({ dealId: 'd1', dealId__text: 'Big deal', contactId: 'c1', contactId__text: 'Iyer' });
    expect(Object.fromEntries(new URLSearchParams(activityNewParams('contactId', r({ ...deal, id: 'c9' }), 'Iyer'))))
      .toEqual({ contactId: 'c9', contactId__text: 'Iyer', accountId: 'a1', accountId__text: 'Acme' });
    expect(activityNewParams('leadId', r({ ...deal, id: 'l1' }), 'Rao')).toBe('leadId=l1&leadId__text=Rao');
  });

  it('knows overdue tasks and open meetings, and starts a new meeting at the next full hour', () => {
    expect(isOverdue(r({ id: 't', status: 'Not Started', dueDate: '2000-01-01' }))).toBe(true);
    expect(isOverdue(r({ id: 't', status: 'Completed', dueDate: '2000-01-01' }))).toBe(false);
    expect(isOverdue(r({ id: 't', status: 'Not Started', dueDate: null }))).toBe(false);
    const now = Date.parse('2027-01-10T10:00:00Z');
    expect(isOpenMeeting(r({ id: 'm', status: 'Planned', endsAt: '2027-01-10T11:00:00Z' }), now)).toBe(true);
    expect(isOpenMeeting(r({ id: 'm', status: 'Planned', endsAt: '2027-01-10T09:00:00Z' }), now)).toBe(false);
    expect(isOpenMeeting(r({ id: 'm', status: 'Cancelled', endsAt: '2027-01-10T11:00:00Z' }), now)).toBe(false);
    const { startsAt, endsAt } = nextHour(new Date(2027, 0, 10, 9, 25));
    expect(new Date(startsAt).getHours()).toBe(10);
    expect(new Date(startsAt).getMinutes()).toBe(0);
    expect(Date.parse(endsAt) - Date.parse(startsAt)).toBe(3600_000);
  });

  it('picks one linked record at a time, clearing the group’s others when the kind changes', async () => {
    const onChange = vi.fn();
    const fields = [lookup('accountId', 'Account', 'ACCOUNT', 'account'), lookup('dealId', 'Deal', 'DEAL', 'deal')];
    wrap(<LinkPicker fields={fields} values={{ accountId: 'a1', dealId: 'd1' }} record={{ deal: { id: 'd1', name: 'Big deal' } }} onChange={onChange} control={{ id: 'x' }} />);
    // Shows the most specific link (the deal, not the account it brought along).
    expect(screen.getByRole('combobox', { name: 'Kind of record' })).toHaveValue('dealId');
    expect(screen.getByText('Big deal')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kind of record' }), 'accountId');
    expect(onChange).toHaveBeenCalledWith({ accountId: null, dealId: null });
  });
});

describe('notes', () => {
  it('lists notes and adds one', async () => {
    const posted: unknown[] = [];
    let items = [{ id: 'n1', title: null, body: 'First call went well', author: { id: 'u1', name: 'Asha' }, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', edited: false, can: { edit: true, delete: false } }];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        posted.push(body);
        items = [{ ...items[0]!, id: 'n2', body: body.body, title: body.title }, ...items];
        return json(items[0], 201);
      }
      expect(String(input)).toContain('/notes?module=DEAL&recordId=d1');
      return json({ items, canAdd: true });
    }));
    wrap(<NotesPanel module="DEAL" recordId="d1" />);
    expect(await screen.findByText('First call went well')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit note' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete note' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Note' }), 'Send the price list');
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByText('Send the price list')).toBeInTheDocument();
    expect(posted).toEqual([{ module: 'DEAL', recordId: 'd1', title: null, body: 'Send the price list' }]);
    expect(screen.getByText('Notes (2)')).toBeInTheDocument();
  });
});
