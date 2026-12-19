import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { setAccessToken } from '@/lib/api';
import { AuthProvider } from '@/lib/auth';
import { editScopes, ProfilesPage, setAllViewScopes, setRight, type AccessProfile, type AccessRole, type Catalog, type ModuleRights } from './AccessPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const none = (module: string): ModuleRights => ({ module, canView: false, canCreate: false, canEdit: false, canDelete: false, canImport: false, canExport: false, viewScope: 'NONE', editScope: 'NONE' });

const CATALOG: Catalog = {
  modules: [
    { module: 'LEAD', label: 'Leads', fields: [
      { key: 'lastName', label: 'Last name', required: true, readOnly: false },
      { key: 'phone', label: 'Phone', required: false, readOnly: false },
      { key: 'name', label: 'Lead name', required: false, readOnly: true },
    ] },
    { module: 'DEAL', label: 'Deals', fields: [] },
  ],
  systemPermissions: [{ key: 'audit.view', label: 'View audit log', description: 'See who changed what' }, { key: 'profiles.manage', label: 'Manage profiles and roles', description: 'x' }],
};
const PROFILES: AccessProfile[] = [
  { id: 'p-admin', name: 'Administrator', description: null, isSystem: true, systemPermissions: ['audit.view', 'profiles.manage'], modules: [], fields: [], _count: { users: 1 } },
  {
    id: 'p-exec', name: 'Sales Executive', description: 'Own records', isSystem: false, systemPermissions: [], _count: { users: 3 },
    modules: [{ ...none('LEAD'), canView: true, canCreate: true, canEdit: true, viewScope: 'OWN', editScope: 'OWN' }], fields: [],
  },
];
const ROLES: AccessRole[] = [
  { id: 'r-ceo', name: 'CEO', path: 'ceo', parentId: null, shareWithPeers: false, users: [{ id: 'u1', name: 'Asha Admin', email: 'a@x.in', status: 'ACTIVE', profile: { id: 'p-admin', name: 'Administrator' } }] },
  { id: 'r-sales', name: 'Sales Manager', path: 'ceo/sales', parentId: 'r-ceo', shareWithPeers: false, users: [] },
  { id: 'r-exec', name: 'Sales Executive', path: 'ceo/sales/exec', parentId: 'r-sales', shareWithPeers: false, users: [] },
];

function setup(entry = '/settings/profiles') {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const path = url.replace(/^.*\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    if (path.startsWith('/auth/')) return json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'x' });
    if (method !== 'GET') calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/admin/access/catalog') return json(200, CATALOG);
    if (path.startsWith('/admin/access/profiles')) return json(method === 'POST' ? 201 : 200, method === 'POST' ? { id: 'p-new', profiles: PROFILES } : PROFILES);
    if (path.startsWith('/admin/access/roles')) return json(200, ROLES);
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <AuthProvider><ToastProvider><ProfilesPage /></ToastProvider></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

describe('profile rights', () => {
  it('keeps a row consistent: rights need View, and seeing and editing need a scope', () => {
    const edit = setRight(none('LEAD'), 'canEdit', true);
    expect(edit).toMatchObject({ canView: true, canEdit: true, viewScope: 'OWN', editScope: 'OWN' });
    expect(setRight(edit, 'canEdit', false)).toMatchObject({ canView: true, editScope: 'NONE' });
    expect(setRight(edit, 'canView', false)).toEqual(none('LEAD'));
    expect(editScopes('TEAM')).toEqual(['OWN', 'TEAM']);
    expect(editScopes('ALL')).toEqual(['OWN', 'SUBORDINATES', 'TEAM', 'TERRITORY', 'ALL']);
  });

  it('sets “Sees” on every viewable module, narrowing edits and leaving the catalogue alone', () => {
    const deal = { ...setRight(none('DEAL'), 'canEdit', true), viewScope: 'ALL' as const, editScope: 'ALL' as const };
    const product = { ...setRight(none('PRODUCT'), 'canView', true), viewScope: 'ALL' as const };
    const rows = setAllViewScopes([deal, product, none('LEAD')], 'OWN', new Set(['PRODUCT']));
    expect(rows[0]).toMatchObject({ viewScope: 'OWN', editScope: 'OWN' });
    expect(rows[1]).toEqual(product);
    expect(rows[2]).toEqual(none('LEAD'));
    expect(setAllViewScopes([rows[0]!], 'ALL', new Set())[0]).toMatchObject({ viewScope: 'ALL', editScope: 'OWN' });
  });
});

describe('ProfilesPage', () => {
  afterEach(() => { vi.unstubAllGlobals(); setAccessToken(null); });

  it('locks the Administrator profile', async () => {
    setup();
    expect(await screen.findByText('The Administrator profile always has every right')).toBeInTheDocument();
    expect(screen.getByLabelText('Leads: View')).toBeDisabled();
  });

  it('changes rights, whose records, special permissions and field access, then saves', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: /Sales Executive/ }));
    await userEvent.selectOptions(screen.getByLabelText('Leads: sees'), 'SUBORDINATES');
    await userEvent.click(screen.getByLabelText('Leads: Delete'));
    await userEvent.click(screen.getByLabelText('Deals: Export'));
    await userEvent.click(screen.getByLabelText('View audit log'));
    await userEvent.click(screen.getByLabelText('Phone: hidden'));
    expect(screen.getByLabelText('Last name: read and write')).toBeDisabled();
    expect(screen.queryByLabelText('Lead name: read and write')).not.toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      method: 'PUT', path: '/admin/access/profiles/p-exec',
      body: {
        name: 'Sales Executive', systemPermissions: ['audit.view'],
        modules: [
          { module: 'LEAD', canView: true, canDelete: true, viewScope: 'SUBORDINATES', editScope: 'OWN' },
          { module: 'DEAL', canView: true, canExport: true, viewScope: 'OWN', editScope: 'NONE' },
        ],
        fields: [{ module: 'LEAD', field: 'phone', access: 'HIDDEN' }],
      },
    });
  });

  it('copies a profile into a new one', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'New profile' }));
    await userEvent.type(screen.getByLabelText(/Profile name/, { selector: 'dialog input' }), 'Inside Sales');
    await userEvent.selectOptions(screen.getByLabelText('Copy rights from'), 'p-exec');
    await userEvent.click(screen.getByRole('button', { name: 'Create profile', hidden: true }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/admin/access/profiles', body: { name: 'Inside Sales', description: null, cloneFrom: 'p-exec' } }]));
  });

  it('adds a role below another, shares data with peers, and deletes a role', async () => {
    const calls = setup('/settings/profiles?tab=roles');
    const tree = await screen.findByRole('list', { name: 'Role hierarchy' });
    expect(within(tree).getByText('Asha Admin')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Options for Sales Manager' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Add role below' }));
    await userEvent.type(screen.getByLabelText(/Role name/), 'North Zone');
    expect(screen.getByLabelText('Reports to')).toHaveValue('r-sales');
    await userEvent.click(screen.getByLabelText(/Share data with peers/));
    await userEvent.click(screen.getByRole('button', { name: 'Add role', hidden: true }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/admin/access/roles', body: { name: 'North Zone', shareWithPeers: true, parentId: 'r-sales' } }]));

    await userEvent.click(screen.getByRole('button', { name: 'Options for Sales Manager' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete role' }));
    expect(screen.getByText('Sales Executive will report to CEO.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete role', hidden: true }));
    await waitFor(() => expect(calls[1]).toEqual({ method: 'DELETE', path: '/admin/access/roles/r-sales', body: undefined }));
    expect(screen.queryByRole('menuitem', { name: 'Delete role' })).not.toBeInTheDocument();
  });
});
