import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomField, FieldMeta, ModuleMeta, RecordRow } from '@/lib/types';
import { InlineField, useRecordPatch, type Patch } from './InlineEdit';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const field = (over: Partial<FieldMeta>): FieldMeta => ({
  name: 'x', label: 'X', type: 'text', section: 'Lead', required: false, readOnly: false, list: true, filterable: true, sortable: true, ...over,
});
const company = field({ name: 'company', label: 'Company' });
const status = field({ name: 'leadStatus', label: 'Lead status', type: 'picklist', options: ['New', 'Lost Lead'] });
const lostReason: CustomField = {
  id: 'c1', apiName: 'lost_reason', label: 'Lost reason', type: 'PICKLIST', required: false, unique: false,
  options: { values: ['Price', 'Competition'] }, sortOrder: 0, readOnly: false,
};
const meta = {
  module: 'LEAD', path: 'leads', label: 'Lead', fields: [company, status], customFields: [lostReason],
  fieldRules: [{ id: 'r1', name: 'Lost reason', conditionField: 'leadStatus', operator: 'IN', values: ['Lost Lead'], requiredFields: ['customFields.lost_reason'], showFields: [], hideFields: [], askInPopup: true }],
} as unknown as ModuleMeta;
const ROW = { id: 'lead-1', version: 3, company: 'Acme', leadStatus: 'New', customFields: {} } as unknown as RecordRow;

function Harness() {
  const patcher = useRecordPatch(meta, ROW);
  const [editing, setEditing] = useState<string | null>(null);
  const save = (patch: Patch, done: () => void, fail: (e: unknown) => void) => patcher.save(patch, { title: 'Change', onSaved: done, onError: fail });
  return (
    <dl>
      {[company, status].map((f) => (
        <InlineField key={f.name} label={f.label} field={f} row={ROW} editable editing={editing === f.name}
          onEditingChange={(on) => setEditing(on ? f.name : null)} onSave={save} pending={patcher.pending}>
          {String(ROW[f.name])}
        </InlineField>
      ))}
      {patcher.dialog}
    </dl>
  );
}

function setup(reply: (body: Record<string, unknown>) => Response = (b) => json(200, { ...ROW, ...b, version: 4 })) {
  const calls: { method: string; path: string; ifMatch?: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method: init?.method ?? 'GET', path: String(input), ifMatch: new Headers(init?.headers).get('If-Match') ?? undefined, body });
    return reply(body);
  }));
  render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>);
  return calls;
}

describe('InlineField', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves one field in place with the record version', async () => {
    const calls = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Company' }));
    const input = screen.getByLabelText('Company');
    await userEvent.clear(input);
    await userEvent.type(input, 'Acme Infotech{Enter}');
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/v1/leads/lead-1', ifMatch: '"3"', body: { company: 'Acme Infotech' } }]));
    await waitFor(() => expect(screen.queryByLabelText('Company')).not.toBeInTheDocument());
  });

  it('asks for the lost reason before marking the lead lost', async () => {
    const calls = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Lead status' }));
    await userEvent.selectOptions(screen.getByLabelText('Lead status'), 'Lost Lead');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls).toHaveLength(0);
    const dialog = (await screen.findByRole('heading', { name: 'Change', hidden: true })).closest('dialog')!;
    await userEvent.selectOptions(within(dialog).getByLabelText(/Lost reason/), 'Price');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save', hidden: true }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ leadStatus: 'Lost Lead', customFields: { lost_reason: 'Price' } }));
  });

  it('shows the server message under the field when a save is refused', async () => {
    setup(() => json(409, { statusCode: 409, code: 'VERSION_CONFLICT', message: 'Someone else changed this record' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit Company' }));
    await userEvent.type(screen.getByLabelText('Company'), ' Ltd{Enter}');
    expect(await screen.findByText('Someone else changed this record')).toBeInTheDocument();
    expect(screen.getByLabelText('Company')).toBeInTheDocument();
  });
});

