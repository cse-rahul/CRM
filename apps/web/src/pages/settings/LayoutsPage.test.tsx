import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@/components/Toast';
import { dropKey, insertField, layoutBody, PicklistEditor, type Picklist, layoutProblems, LayoutsPage, moveField, moveSection, toDraft, type DraftSection, type LayoutField } from './LayoutsPage';

const field = (key: string, label: string, over: Partial<LayoutField> = {}): LayoutField => ({
  key, label, defaultLabel: label, type: 'text', custom: false, required: false, unique: false, canBeUnique: true, canRequire: true, removable: true, ...over,
});
const SECTIONS = [
  { name: 'Lead', fields: [field('lastName', 'Last name', { required: true, requiredLocked: true, removable: false, system: true }), field('email', 'Email', { type: 'email' }), field('phone', 'Phone', { type: 'phone' })] },
  { name: 'Additional information', fields: [field('customFields.erp', 'ERP code', { custom: true, type: 'TEXT', id: 'cf-erp', apiName: 'erp' })] },
];

const keys = (d: DraftSection[]) => d.map((x) => x.columns.map((c) => c.map((f) => f.key)));

describe('layout helpers', () => {
  it('splits a plain list into two columns, left, right, left', () => {
    expect(keys(toDraft(SECTIONS))).toEqual([[['lastName', 'phone'], ['email']], [['customFields.erp'], []]]);
  });

  it('moves a field without shifting the other column', () => {
    const d = toDraft([{ name: 'Lead', columns: [[field('a', 'A'), field('b', 'B'), field('c', 'C')], [field('x', 'X'), field('y', 'Y'), field('z', 'Z')]] }]);
    // Left to right: the left column closes up, the right opens a gap; nothing else moves.
    expect(keys(moveField(d, { section: 0, column: 0, index: 0 }, { section: 0, column: 1, index: 1 }))).toEqual([[['b', 'c'], ['x', 'a', 'y', 'z']]]);
    // Right to left, at the end.
    expect(keys(moveField(d, { section: 0, column: 1, index: 2 }, { section: 0, column: 0, index: 3 }))).toEqual([[['a', 'b', 'c', 'z'], ['x', 'y']]]);
    // Within a column: only that column changes.
    expect(keys(moveField(d, { section: 0, column: 0, index: 0 }, { section: 0, column: 0, index: 2 }))).toEqual([[['b', 'a', 'c'], ['x', 'y', 'z']]]);
  });

  it('moves fields across sections, and sections', () => {
    const d = toDraft(SECTIONS);
    expect(keys(moveField(d, { section: 1, column: 0, index: 0 }, { section: 0, column: 1, index: 0 }))).toEqual([[['lastName', 'phone'], ['customFields.erp', 'email']], [[], []]]);
    expect(moveSection(d, 1, 0).map((x) => x.name)).toEqual(['Additional information', 'Lead']);
  });

  it('builds the request and finds problems', () => {
    const d = toDraft(SECTIONS);
    expect(layoutBody(d)).toEqual({
      sections: [{ name: 'Lead', columns: [['lastName', 'phone'], ['email']] }, { name: 'Additional information', columns: [['customFields.erp'], []] }],
      labels: { lastName: 'Last name', email: 'Email', phone: 'Phone', 'customFields.erp': 'ERP code' },
      unique: [],
      required: ['lastName'],
      unused: [],
      picklists: {},
    });
    const fax = field('fax', 'Fax');
    expect(layoutBody(d, [fax])).toMatchObject({ unused: ['fax'], labels: { fax: 'Fax' } });
    expect(dropKey(layoutBody(d), 'customFields.erp')).toMatchObject({ sections: [{ columns: [['lastName', 'phone'], ['email']] }, { columns: [[], []] }] });
    expect(keys(insertField(d, fax, { section: 1, column: 1, index: 0 }))[1]).toEqual([['customFields.erp'], ['fax']]);
    expect(layoutProblems([...d, { ...d[0]!, id: 'x', name: ' lead ', columns: [[], []] }])).toEqual(['There are two sections called "lead".']);
    expect(layoutProblems([{ ...d[0]!, name: 'System' }])).toEqual(['"System" is kept by the app; choose another section name.']);
  });
});

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider>
      <MemoryRouter initialEntries={['/settings/modules/LEAD']}>
        <Routes><Route path="/settings/modules/:module" element={<LayoutsPage />} /></Routes>
      </MemoryRouter>
    </ToastProvider>
  </QueryClientProvider>,
);
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('LayoutsPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps system fields on the layout and deletes a custom field', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      calls.push(`${init?.method ?? 'GET'} ${path.replace(/^.*\/api\/v1/, '')}`);
      if (path.endsWith('/meta/modules')) return ok([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/admin/custom-fields/cf-erp')) return new Response(null, { status: 204 });
      if (path.endsWith('/admin/layouts/LEAD')) return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections: SECTIONS, unused: [] });
      return new Response('{}', { status: 404 });
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Options for Last name' }));
    expect(screen.getByText('System field: stays on the layout')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Remove from layout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete field' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Options for ERP code' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete field' }));
    const dialogButtons = screen.getAllByRole('button', { name: 'Delete field', hidden: true });
    await userEvent.click(dialogButtons[dialogButtons.length - 1]!);
    await waitFor(() => expect(calls).toContain('DELETE /admin/custom-fields/cf-erp'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Options for ERP code' })).not.toBeInTheDocument());
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('moves, renames, marks required and unique, removes a field, then saves the layout', async () => {
    let sent: Record<string, unknown> | undefined;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      if (path.endsWith('/meta/modules')) return ok([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/admin/layouts/LEAD') && init?.method === 'PUT') { sent = JSON.parse(String(init.body)); return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections: SECTIONS }); }
      if (path.endsWith('/admin/layouts/LEAD')) return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections: SECTIONS });
      return new Response('{}', { status: 404 });
    }));
    renderPage();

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
    await menu('Email', 'Remove from layout');
    expect(screen.getByRole('button', { name: 'Add Email back' })).toBeInTheDocument();
    await menu('ERP code', 'Edit properties');
    await userEvent.selectOptions(screen.getByLabelText('Section for ERP code'), '0');
    await userEvent.click(screen.getByRole('button', { name: 'Done', hidden: true }));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await userEvent.click(save);
    await waitFor(() => expect(sent).toMatchObject({
      sections: [{ name: 'Lead', columns: [['phone', 'lastName'], ['customFields.erp']] }, { name: 'Additional information', columns: [[], []] }],
      labels: { phone: 'Mobile', email: 'Email' },
      unique: ['phone'],
      required: ['phone', 'lastName'],
      unused: ['email'],
    }));
  }, 15_000); // many clicks: slow when the whole suite runs at once
});

describe('picklist values', () => {
  const PICK: Picklist = {
    values: ['New', 'Web', 'Trade Show'], defaults: ['New', 'Web', 'Trade Show'], keep: ['New'], editable: true,
    usage: [{ value: 'Trade Show', count: 3 }, { value: 'Fair', count: 2 }], sharedWith: ['Contacts', 'Deals'],
  };
  function Harness({ initial }: { initial: Picklist }) {
    const [values, setValues] = useState(initial.values);
    return <><PicklistEditor picklist={initial} values={values} onChange={setValues} /><output aria-label="values">{values.join('|')}</output></>;
  }

  it('adds, removes and restores values; app values stay; values still on records can come back', async () => {
    render(<Harness initial={PICK} />);
    expect(screen.getByText('Shared with Contacts and Deals: changes apply there too.')).toBeInTheDocument();
    expect(screen.getByLabelText('New is used by the app')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove New' })).not.toBeInTheDocument();
    expect(screen.getByText('3 records')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove Trade Show' }));
    expect(screen.getByLabelText('values')).toHaveTextContent('New|Web');
    expect(screen.getByText('Trade Show: kept on 3 records')).toBeInTheDocument();
    expect(screen.getByText('Fair: kept on 2 records')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('New value'), 'web');
    expect(screen.getByRole('button', { name: 'Add value' })).toBeDisabled();
    await userEvent.clear(screen.getByLabelText('New value'));
    await userEvent.type(screen.getByLabelText('New value'), 'Exhibition{Enter}');
    expect(screen.getByLabelText('values')).toHaveTextContent('New|Web|Exhibition');

    const fair = screen.getByText('Fair: kept on 2 records').closest('li')!;
    await userEvent.click(within(fair).getByRole('button', { name: 'Add back' }));
    expect(screen.getByLabelText('values')).toHaveTextContent('New|Web|Exhibition|Fair');

    await userEvent.click(screen.getByRole('button', { name: "Restore the app's values" }));
    expect(screen.getByLabelText('values')).toHaveTextContent('New|Web|Trade Show');
  });

  it('shows the values the app sets, without changing them', () => {
    render(<Harness initial={{ ...PICK, editable: false }} />);
    expect(screen.getByText(/cannot change/)).toBeInTheDocument();
    expect(screen.queryByLabelText('New value')).not.toBeInTheDocument();
  });

  it('sends changed values with the layout', async () => {
    let sent: { picklists?: Record<string, string[]> } | undefined;
    const sections = [{ name: 'Lead', fields: [field('lastName', 'Last name'), field('leadSource', 'Lead source', { type: 'picklist', canBeUnique: false, picklist: PICK })] }];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace(/\?.*$/, '');
      if (path.endsWith('/meta/modules')) return ok([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path.endsWith('/admin/layouts/LEAD') && init?.method === 'PUT') sent = JSON.parse(String(init.body));
      if (path.endsWith('/admin/layouts/LEAD')) return ok({ module: 'LEAD', label: 'Lead', plural: 'Leads', sections, unused: [] });
      return new Response('{}', { status: 404 });
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Options for Lead source' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit picklist values' }));
    await userEvent.type(screen.getByLabelText('New value'), 'Exhibition{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Web', hidden: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Done', hidden: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Save layout' }));
    await waitFor(() => expect(sent?.picklists).toEqual({ leadSource: ['New', 'Trade Show', 'Exhibition'] }));
    vi.unstubAllGlobals();
  });
});
