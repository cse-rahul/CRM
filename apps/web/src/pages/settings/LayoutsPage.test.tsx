import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { insertField, layoutBody, layoutProblems, LayoutsPage, moveField, moveSection, toDraft, type LayoutField } from './LayoutsPage';

const field = (key: string, label: string, over: Partial<LayoutField> = {}): LayoutField => ({
  key, label, defaultLabel: label, type: 'text', custom: false, required: false, unique: false, canBeUnique: true, canRequire: true, removable: true, ...over,
});
const SECTIONS = [
  { name: 'Lead', fields: [field('lastName', 'Last name', { required: true, requiredLocked: true, removable: false }), field('email', 'Email', { type: 'email' }), field('phone', 'Phone', { type: 'phone' })] },
  { name: 'Additional information', fields: [field('customFields.erp', 'ERP code', { custom: true, type: 'TEXT' })] },
];

describe('layout helpers', () => {
  it('moves fields within and across sections, and sections', () => {
    const d = toDraft(SECTIONS);
    const down = moveField(d, { section: 0, index: 0 }, { section: 0, index: 2 });
    expect(down[0]!.fields.map((f) => f.key)).toEqual(['email', 'lastName', 'phone']);
    const across = moveField(d, { section: 1, index: 0 }, { section: 0, index: 1 });
    expect(across.map((s) => s.fields.map((f) => f.key))).toEqual([['lastName', 'customFields.erp', 'email', 'phone'], []]);
    expect(moveSection(d, 1, 0).map((s) => s.name)).toEqual(['Additional information', 'Lead']);
  });

  it('builds the request and finds problems', () => {
    const d = toDraft(SECTIONS);
    expect(layoutBody(d)).toEqual({
      sections: [{ name: 'Lead', fields: ['lastName', 'email', 'phone'] }, { name: 'Additional information', fields: ['customFields.erp'] }],
      labels: { lastName: 'Last name', email: 'Email', phone: 'Phone', 'customFields.erp': 'ERP code' },
      unique: [],
      required: ['lastName'],
      unused: [],
    });
    const fax = field('fax', 'Fax');
    expect(layoutBody(d, [fax])).toMatchObject({ unused: ['fax'], labels: { fax: 'Fax' } });
    expect(insertField(d, fax, { section: 1, index: 0 })[1]!.fields.map((f) => f.key)).toEqual(['fax', 'customFields.erp']);
    expect(layoutProblems([...d, { ...d[0]!, id: 'x', name: ' lead ', fields: [] }])).toEqual(['There are two sections called "lead".']);
    expect(layoutProblems([{ ...d[0]!, name: 'System' }])).toEqual(['"System" is kept by the app; choose another section name.']);
  });
});

describe('LayoutsPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('moves, renames, marks required and unique, removes a field, then saves the layout', async () => {
    let sent: Record<string, unknown> | undefined;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path.endsWith('/meta/modules')) return ok([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/admin/layouts/LEAD') && init?.method === 'PUT') { sent = JSON.parse(String(init.body)); return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections: SECTIONS }); }
      if (path.endsWith('/admin/layouts/LEAD')) return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections: SECTIONS });
      return new Response('{}', { status: 404 });
    }));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><LayoutsPage /></ToastProvider></QueryClientProvider>);

    await screen.findByRole('button', { name: 'Options for Phone' });
    const save = screen.getByRole('button', { name: 'Save layout' });
    expect(save).toBeDisabled();
    const menu = async (f: string, item: string) => {
      await userEvent.click(screen.getByRole('button', { name: `Options for ${f}` }));
      await userEvent.click(screen.getByRole('menuitem', { name: item }));
    };
    await menu('Phone', 'Move up');
    await menu('Phone', 'Edit properties');
    const name = screen.getByLabelText('Name of Phone');
    await userEvent.clear(name);
    await userEvent.type(name, 'Mobile');
    await userEvent.click(screen.getByRole('button', { name: 'Done', hidden: true }));
    await menu('Mobile', 'Do not allow duplicate values');
    await menu('Mobile', 'Mark as required');
    await menu('Email', 'Remove field');
    expect(screen.getByRole('button', { name: 'Add Email back' })).toBeInTheDocument();
    await menu('ERP code', 'Edit properties');
    await userEvent.selectOptions(screen.getByLabelText('Section for ERP code'), '0');
    await userEvent.click(screen.getByRole('button', { name: 'Done', hidden: true }));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await userEvent.click(save);
    await waitFor(() => expect(sent).toMatchObject({
      sections: [{ name: 'Lead', fields: ['lastName', 'phone', 'customFields.erp'] }, { name: 'Additional information', fields: [] }],
      labels: { phone: 'Mobile', email: 'Email' },
      unique: ['phone'],
      required: ['lastName', 'phone'],
      unused: ['email'],
    }));
  });
});
