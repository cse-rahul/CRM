import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, KeyRound, Lock, MoreHorizontal, Pencil, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import {
  Avatar, Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Menu, MenuItem, Notice, PageHeader, Select, Spinner, Tabs,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

// ───────────── Types ─────────────

type Scope = 'NONE' | 'OWN' | 'SUBORDINATES' | 'TEAM' | 'TERRITORY' | 'ALL';
type Access = 'HIDDEN' | 'READ' | 'WRITE';
export interface ModuleRights {
  module: string; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean; canImport: boolean; canExport: boolean;
  viewScope: Scope; editScope: Scope;
}
export interface AccessProfile {
  id: string; name: string; description: string | null; isSystem: boolean; systemPermissions: string[];
  modules: ModuleRights[]; fields: { module: string; field: string; access: Access }[]; _count: { users: number };
}
export interface Catalog {
  modules: { module: string; label: string; shared?: boolean; fields: { key: string; label: string; required: boolean; readOnly: boolean }[] }[];
  systemPermissions: { key: string; label: string; description: string }[];
}
export interface AccessRole {
  id: string; name: string; path: string; parentId: string | null; shareWithPeers: boolean;
  users: { id: string; name: string; email: string; status: string; profile: { id: string; name: string } }[];
}

const SCOPE_LABEL: Record<Scope, string> = {
  NONE: '—', OWN: 'Private — own only', SUBORDINATES: 'Own + subordinates', TEAM: 'Own + team', TERRITORY: 'Own + territory', ALL: 'Public — all records',
};
const SCOPES: Scope[] = ['OWN', 'SUBORDINATES', 'TEAM', 'TERRITORY', 'ALL'];
const RIGHTS = [
  { key: 'canView', label: 'View' }, { key: 'canCreate', label: 'Create' }, { key: 'canEdit', label: 'Edit' },
  { key: 'canDelete', label: 'Delete' }, { key: 'canImport', label: 'Import' }, { key: 'canExport', label: 'Export' },
] as const;
type Right = (typeof RIGHTS)[number]['key'];
const ADMINISTRATOR = 'Administrator';

const blank = (module: string): ModuleRights => ({
  module, canView: false, canCreate: false, canEdit: false, canDelete: false, canImport: false, canExport: false, viewScope: 'NONE', editScope: 'NONE',
});

/**
 * Turn one right on or off, keeping the row consistent: other rights need View; seeing and editing need a scope
 * (edits default to the records it sees).
 */
export function setRight(m: ModuleRights, right: Right, on: boolean): ModuleRights {
  let next = { ...m, [right]: on };
  if (right === 'canView' && !on) next = blank(m.module);
  if (on && right !== 'canView') next.canView = true;
  if (next.canView && next.viewScope === 'NONE') next.viewScope = 'OWN';
  const edits = next.canEdit || next.canDelete;
  if (edits && next.editScope === 'NONE') next.editScope = next.viewScope;
  if (!edits) next.editScope = 'NONE';
  return next;
}

/** Whose records a profile may edit, given whose it sees: the same, its own, or anything when it sees all. */
export const editScopes = (view: Scope): Scope[] => SCOPES.filter((s) => s === view || s === 'OWN' || view === 'ALL');

/** Change what one module sees, narrowing what it edits if that would go beyond what it sees. */
export const setViewScope = (m: ModuleRights, viewScope: Scope): ModuleRights => ({
  ...m, viewScope, editScope: m.editScope === 'NONE' || editScopes(viewScope).includes(m.editScope) ? m.editScope : viewScope,
});

/** Set "Sees" on every module the profile can view, except catalogue modules, which are always seen in full. */
export const setAllViewScopes = (modules: ModuleRights[], viewScope: Scope, shared: ReadonlySet<string>): ModuleRights[] =>
  modules.map((m) => (m.canView && !shared.has(m.module) ? setViewScope(m, viewScope) : m));

interface Draft { name: string; description: string; systemPermissions: string[]; modules: ModuleRights[]; fields: Record<string, Access> }
const toDraft = (p: AccessProfile, catalog: Catalog): Draft => ({
  name: p.name,
  description: p.description ?? '',
  systemPermissions: [...p.systemPermissions].sort(),
  modules: catalog.modules.map((c) => ({ ...blank(c.module), ...pick(p.modules.find((m) => m.module === c.module)) })),
  fields: Object.fromEntries(p.fields.map((f) => [`${f.module}.${f.field}`, f.access])),
});
const pick = (m?: ModuleRights): Partial<ModuleRights> => (m ? {
  canView: m.canView, canCreate: m.canCreate, canEdit: m.canEdit, canDelete: m.canDelete, canImport: m.canImport, canExport: m.canExport,
  viewScope: m.viewScope, editScope: m.editScope,
} : {});
/** The request body: every module's rights, and the fields that are not plain read & write. */
export const profileBody = (d: Draft) => ({
  name: d.name.trim(),
  description: d.description.trim() || null,
  systemPermissions: d.systemPermissions,
  modules: d.modules,
  fields: Object.entries(d.fields).filter(([, a]) => a !== 'WRITE').map(([k, access]) => {
    const dot = k.indexOf('.');
    return { module: k.slice(0, dot), field: k.slice(dot + 1), access };
  }),
});

function useAccessData() {
  const catalog = useQuery({ queryKey: ['admin', 'access', 'catalog'], queryFn: ({ signal }) => api<Catalog>('/admin/access/catalog', { signal }) });
  const profiles = useQuery({ queryKey: ['admin', 'access', 'profiles'], queryFn: ({ signal }) => api<AccessProfile[]>('/admin/access/profiles', { signal }) });
  const roles = useQuery({ queryKey: ['admin', 'access', 'roles'], queryFn: ({ signal }) => api<AccessRole[]>('/admin/access/roles', { signal }) });
  return { catalog, profiles, roles };
}

/** After a change: refresh these lists, the users page's pickers, and the signed-in user's own rights. */
function useAfterChange() {
  const qc = useQueryClient();
  const { reload } = useAuth();
  return async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['admin'] }),
      qc.invalidateQueries({ queryKey: ['meta'] }),
      // The signed-in user's own rights may have changed; a failed re-read must not undo the save.
      reload().catch(() => undefined),
    ]);
  };
}

// ───────────── Page ─────────────

/** Settings → Profiles and roles: what people may do (profiles) and whose records they see (roles). */
export function ProfilesPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'roles' ? 'roles' : 'profiles';
  const { catalog, profiles, roles } = useAccessData();
  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title="Profiles and roles" icon={<ShieldCheck />}
        description="Profiles decide what people can do in each module and which fields they see. Roles form the hierarchy that decides whose records they see." />
      <Tabs value={tab} onChange={(t) => setParams(t === 'roles' ? { tab: 'roles' } : {})}
        items={[{ id: 'profiles', label: 'Profiles', count: profiles.data?.length }, { id: 'roles', label: 'Roles and hierarchy', count: roles.data?.length }]} />
      <ErrorAlert error={catalog.error ?? profiles.error ?? roles.error} />
      {tab === 'profiles'
        ? (catalog.data && profiles.data ? <ProfilesTab catalog={catalog.data} profiles={profiles.data} /> : <Spinner label="Loading profiles" />)
        : (roles.data ? <RolesTab roles={roles.data} /> : <Spinner label="Loading roles" />)}
    </div>
  );
}

// ───────────── Profiles ─────────────

function ProfilesTab({ catalog, profiles }: { catalog: Catalog; profiles: AccessProfile[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const profile = profiles.find((p) => p.id === selected) ?? profiles[0];
  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <Card className="p-2">
        <ul aria-label="Profiles">
          {profiles.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => setSelected(p.id)} aria-current={profile?.id === p.id}
                className={cn('flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-sm', profile?.id === p.id ? 'bg-brand-50 font-medium text-brand-700' : 'hover:bg-slate-50')}>
                {p.name === ADMINISTRATOR && <Lock className="size-3.5 shrink-0 text-slate-400" aria-hidden />}
                <span className="flex-1 truncate">{p.name}</span>
                <span className="text-xs text-slate-500" title="Users">{p._count.users}</span>
              </button>
            </li>
          ))}
        </ul>
        <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden /> New profile</Button>
      </Card>
      {profile && <ProfileEditor key={profile.id} profile={profile} catalog={catalog} profiles={profiles} onDeleted={() => setSelected(null)} />}
      {creating && <NewProfileDialog profiles={profiles} from={profile?.id} onClose={() => setCreating(false)} onCreated={(id) => { setSelected(id); setCreating(false); }} />}
    </div>
  );
}

function ProfileEditor({ profile, catalog, profiles, onDeleted }: { profile: AccessProfile; catalog: Catalog; profiles: AccessProfile[]; onDeleted: () => void }) {
  const toast = useToast();
  const afterChange = useAfterChange();
  const initial = useMemo(() => toDraft(profile, catalog), [profile, catalog]);
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const [fieldModule, setFieldModule] = useState(catalog.modules.find((m) => m.fields.length)?.module ?? '');
  const [deleting, setDeleting] = useState(false);
  const locked = profile.name === ADMINISTRATOR;
  const dirty = JSON.stringify(profileBody(draft)) !== JSON.stringify(profileBody(initial));

  const save = useMutation({
    mutationFn: () => api<AccessProfile[]>(`/admin/access/profiles/${profile.id}`, { method: 'PUT', body: profileBody(draft) }),
    onSuccess: async () => { await afterChange(); toast(`${draft.name.trim()} saved`); },
  });
  const setModule = (i: number, m: ModuleRights) => setDraft((d) => ({ ...d, modules: d.modules.map((x, j) => (j === i ? m : x)) }));
  const label = (module: string) => catalog.modules.find((m) => m.module === module)?.label ?? module;
  const fields = catalog.modules.find((m) => m.module === fieldModule)?.fields ?? [];
  const shared = useMemo(() => new Set(catalog.modules.filter((m) => m.shared).map((m) => m.module)), [catalog]);
  const [bulkScope, setBulkScope] = useState<Scope | ''>('');

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-start gap-3 px-5 py-4">
          <div className="grid min-w-64 flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Profile name">{(p) => <Input {...p} value={draft.name} disabled={locked || save.isPending} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}</Field>
            <Field label="Description">{(p) => <Input {...p} value={draft.description} disabled={locked || save.isPending} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}</Field>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-6">
            {dirty && <Badge tone="amber">Unsaved changes</Badge>}
            {!profile.isSystem && <Button variant="outline" onClick={() => setDeleting(true)}><Trash2 className="size-4" aria-hidden /> Delete</Button>}
            <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => setDraft(initial)}>Cancel</Button>
            <Button loading={save.isPending} disabled={locked || !dirty || !draft.name.trim()} onClick={() => save.mutate()}>Save profile</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">
          <Users className="size-3.5" aria-hidden /> {profile._count.users} user{profile._count.users === 1 ? '' : 's'}
          {profile.isSystem ? <Badge tone="slate">Starter profile</Badge> : <Badge tone="sky">Custom profile</Badge>}
        </div>
        <ErrorAlert error={save.error} className="mx-5 mb-4" />
      </Card>
      {locked && (
        <Notice tone="slate" icon={<Lock />} title="The Administrator profile always has every right">
          It cannot be changed, so the organisation always has someone who can manage it. Copy it with New profile to make a variant.
        </Notice>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="Module rights" />
        <div className="space-y-1 px-5 pb-2 text-xs text-slate-500">
          <p>
            “Sees” and “Edits” decide whose records: <strong>Private</strong> (their own), their own plus their subordinates’ in the role hierarchy,
            their team’s or territory’s, or <strong>Public</strong> (all records). Set this per module for each profile — for example Accounts public and Deals private.
          </p>
          <p>Products and price books are the shared catalogue: anyone who can view them sees them all, so quotes and invoices can always pick any product.</p>
        </div>
        {!locked && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/60 px-5 py-2 text-xs">
            <span className="text-slate-600">Set “Sees” on every module it can view:</span>
            <Select aria-label="Sees on every module" className="h-8 w-48 py-0 text-xs" value={bulkScope} onChange={(e) => setBulkScope(e.target.value as Scope | '')}>
              <option value="">Choose…</option>
              {SCOPES.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
            </Select>
            <Button size="sm" variant="outline" disabled={!bulkScope}
              onClick={() => { if (bulkScope) { setDraft((d) => ({ ...d, modules: setAllViewScopes(d.modules, bulkScope, shared) })); setBulkScope(''); } }}>
              Apply to all
            </Button>
            <span className="text-slate-400">Then adjust single modules below, and save.</span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-600">
              <tr>
                <th scope="col" className="px-4 py-2 text-left font-medium">Module</th>
                {RIGHTS.map((r) => <th key={r.key} scope="col" className="px-2 py-2 text-center font-medium">{r.label}</th>)}
                <th scope="col" className="px-2 py-2 text-left font-medium">Sees</th>
                <th scope="col" className="px-2 py-2 text-left font-medium">Edits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.modules.map((m, i) => (
                <tr key={m.module} className={cn(!m.canView && 'text-slate-400')}>
                  <th scope="row" className="px-4 py-1.5 text-left font-medium">
                    {label(m.module)}
                    {shared.has(m.module) && <Badge tone="sky" className="ml-2">Shared catalogue</Badge>}
                  </th>
                  {RIGHTS.map((r) => (
                    <td key={r.key} className="px-2 py-1.5 text-center">
                      <input type="checkbox" aria-label={`${label(m.module)}: ${r.label}`} checked={m[r.key]} disabled={locked}
                        onChange={(e) => setModule(i, setRight(m, r.key, e.target.checked))} className="size-4 cursor-pointer accent-brand-600 disabled:cursor-default" />
                    </td>
                  ))}
                  <td className="px-2 py-1.5">
                    <Select aria-label={`${label(m.module)}: sees`} className="h-8 w-48 py-0 text-xs" disabled={locked || !m.canView || shared.has(m.module)}
                      title={shared.has(m.module) ? 'Catalogue data: everyone who can view it sees all of it' : undefined}
                      value={!m.canView ? 'NONE' : shared.has(m.module) ? 'ALL' : m.viewScope}
                      onChange={(e) => setModule(i, setViewScope(m, e.target.value as Scope))}>
                      {!m.canView && <option value="NONE">—</option>}
                      {SCOPES.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                    </Select>
                  </td>
                  <td className="px-2 py-1.5">
                    <Select aria-label={`${label(m.module)}: edits`} className="h-8 w-48 py-0 text-xs" disabled={locked || !(m.canEdit || m.canDelete)} value={m.editScope}
                      onChange={(e) => setModule(i, { ...m, editScope: e.target.value as Scope })}>
                      {!(m.canEdit || m.canDelete) && <option value="NONE">—</option>}
                      {editScopes(shared.has(m.module) ? 'ALL' : m.viewScope).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader title="Special permissions" />
        <ul className="grid grid-cols-1 gap-3 px-5 pb-4 sm:grid-cols-2">
          {catalog.systemPermissions.map((s) => (
            <li key={s.key}>
              <Checkbox label={<span><span className="font-medium text-slate-800">{s.label}</span><span className="block text-xs text-slate-500">{s.description}</span></span>}
                aria-label={s.label} checked={draft.systemPermissions.includes(s.key)} disabled={locked}
                onChange={(e) => setDraft((d) => ({ ...d, systemPermissions: (e.target.checked ? [...d.systemPermissions, s.key] : d.systemPermissions.filter((x) => x !== s.key)).sort() }))} />
            </li>
          ))}
        </ul>
      </Card>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
          <h2 className="text-sm font-semibold text-slate-900">Field access</h2>
          <Select aria-label="Module for field access" className="h-8 w-56 py-0 text-sm" value={fieldModule} onChange={(e) => setFieldModule(e.target.value)}>
            {catalog.modules.filter((m) => m.fields.length).map((m) => <option key={m.module} value={m.module}>{m.label}</option>)}
          </Select>
        </div>
        <p className="px-5 pt-1 pb-2 text-xs text-slate-500">Hidden fields disappear from forms, detail pages, lists and exports for this profile; read-only ones can be seen but not changed. Mandatory fields stay editable.</p>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-medium">Field</th>
              <th scope="col" className="px-2 py-2 text-center font-medium">Hidden</th>
              <th scope="col" className="px-2 py-2 text-center font-medium">Read only</th>
              <th scope="col" className="px-2 py-2 text-center font-medium">Read and write</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {fields.map((f) => {
              const key = `${fieldModule}.${f.key}`;
              const value = draft.fields[key] ?? 'WRITE';
              return (
                <tr key={key}>
                  <th scope="row" className="px-4 py-1.5 text-left font-normal text-slate-800">
                    {f.label}
                    {f.required && <span className="ml-2 text-xs text-slate-400">Mandatory</span>}
                    {f.readOnly && <span className="ml-2 text-xs text-slate-400">Calculated</span>}
                  </th>
                  {(['HIDDEN', 'READ', 'WRITE'] as Access[]).map((a) => {
                    // Mandatory: read and write only. Calculated: hidden or read only (it is never written).
                    const shown = f.required ? a === 'WRITE' : f.readOnly ? a !== 'WRITE' : true;
                    const checked = f.readOnly ? (a === 'HIDDEN' ? value === 'HIDDEN' : value !== 'HIDDEN') : value === a;
                    const store: Access = f.readOnly && a === 'READ' ? 'WRITE' : a;
                    return (
                      <td key={a} className="px-2 py-1.5 text-center">
                        {shown && (
                          <input type="radio" name={key} aria-label={`${f.label}: ${a === 'HIDDEN' ? 'hidden' : a === 'READ' ? 'read only' : 'read and write'}`}
                            checked={checked} disabled={locked || f.required}
                            onChange={() => setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: store } }))}
                            className="size-4 cursor-pointer accent-brand-600 disabled:cursor-default" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {deleting && <DeleteProfileDialog profile={profile} profiles={profiles} onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); onDeleted(); }} />}
    </div>
  );
}

function NewProfileDialog({ profiles, from, onClose, onCreated }: { profiles: AccessProfile[]; from?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const afterChange = useAfterChange();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [cloneFrom, setCloneFrom] = useState(from ?? profiles[0]?.id ?? '');
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/admin/access/profiles', { method: 'POST', body: { name: name.trim(), description: description.trim() || null, cloneFrom } }),
    onSuccess: async (r) => { await afterChange(); toast(`${name.trim()} created`); onCreated(r.id); },
  });
  return (
    <Dialog open onClose={onClose} title="New profile" description="A new profile starts as a copy of another one; then change its rights."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={create.isPending} disabled={!name.trim() || !cloneFrom} onClick={() => create.mutate()}>Create profile</Button></>}>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
        <Field label="Profile name" required>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        <Field label="Description">{(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <Field label="Copy rights from">
          {(p) => <Select {...p} value={cloneFrom} onChange={(e) => setCloneFrom(e.target.value)}>{profiles.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
        </Field>
        <ErrorAlert error={create.error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function DeleteProfileDialog({ profile, profiles, onClose, onDeleted }: { profile: AccessProfile; profiles: AccessProfile[]; onClose: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const afterChange = useAfterChange();
  const others = profiles.filter((p) => p.id !== profile.id);
  const [transferTo, setTransferTo] = useState(others[0]?.id ?? '');
  const remove = useMutation({
    mutationFn: () => api(`/admin/access/profiles/${profile.id}`, { method: 'DELETE', query: profile._count.users ? { transferTo } : {} }),
    onSuccess: async () => { await afterChange(); toast(`${profile.name} deleted`); onDeleted(); },
  });
  return (
    <Dialog open onClose={onClose} title={`Delete ${profile.name}?`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete profile</Button></>}>
      <div className="space-y-4 px-5 py-4 text-sm text-slate-600">
        {profile._count.users ? (
          <Field label={`Move its ${profile._count.users} user${profile._count.users === 1 ? '' : 's'} to`}>
            {(p) => <Select {...p} value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
          </Field>
        ) : <p>No users have this profile.</p>}
        <ErrorAlert error={remove.error} />
      </div>
    </Dialog>
  );
}

// ───────────── Roles ─────────────

const depth = (r: AccessRole) => r.path.split('/').length - 1;
/** A role and every role below it. */
const branch = (roles: AccessRole[], r: AccessRole) => roles.filter((x) => x.path === r.path || x.path.startsWith(`${r.path}/`));

function RolesTab({ roles }: { roles: AccessRole[] }) {
  const [editing, setEditing] = useState<{ role?: AccessRole; parentId?: string } | null>(null);
  const [deleting, setDeleting] = useState<AccessRole | null>(null);
  return (
    <div className="space-y-4">
      <Notice icon={<GitBranch />} title="How the hierarchy decides who sees what">
        Everyone sees the records they own. When a profile’s “Sees” is <strong>Own + subordinates</strong>, its users also see records owned by people
        in every role below theirs. Turn on <strong>Share data with peers</strong> for a role and its users also see each other’s records.
        Profiles with <strong>All records</strong> see everything in that module.
      </Notice>
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Role hierarchy</h2>
          <Button size="sm" variant="outline" onClick={() => setEditing({ parentId: roles[0]?.id })}><Plus className="size-4" aria-hidden /> New role</Button>
        </div>
        <ul aria-label="Role hierarchy" className="divide-y divide-slate-100 border-t border-slate-100">
          {roles.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5 pr-4" style={{ paddingLeft: `${1.25 + depth(r) * 1.75}rem` }}>
              <span className="flex min-w-0 items-center gap-2">
                {depth(r) > 0 && <span className="h-px w-3 bg-slate-300" aria-hidden />}
                <KeyRound className="size-4 shrink-0 text-slate-400" aria-hidden />
                <span className="font-medium text-slate-900">{r.name}</span>
              </span>
              {r.shareWithPeers && <Badge tone="sky">Shares data with peers</Badge>}
              <span className="flex flex-1 flex-wrap items-center gap-1.5">
                {r.users.slice(0, 4).map((u) => (
                  <span key={u.id} className="inline-flex items-center gap-1 rounded-full bg-slate-50 py-0.5 pr-2 pl-0.5 text-xs text-slate-600 ring-1 ring-slate-200" title={`${u.email} · ${u.profile.name}`}>
                    <Avatar name={u.name} size="xs" /> {u.name}
                  </span>
                ))}
                {r.users.length > 4 && <span className="text-xs text-slate-500">+{r.users.length - 4} more</span>}
                {!r.users.length && <span className="text-xs text-slate-400">No users</span>}
              </span>
              <Menu button={(toggle) => (
                <button type="button" onClick={toggle} aria-label={`Options for ${r.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><MoreHorizontal className="size-4" /></button>
              )}>
                {(close) => (
                  <>
                    <MenuItem icon={<Plus />} onClick={() => { setEditing({ parentId: r.id }); close(); }}>Add role below</MenuItem>
                    <MenuItem icon={<Pencil />} onClick={() => { setEditing({ role: r }); close(); }}>Edit role</MenuItem>
                    {r.parentId && <MenuItem danger icon={<Trash2 />} onClick={() => { setDeleting(r); close(); }}>Delete role</MenuItem>}
                  </>
                )}
              </Menu>
            </li>
          ))}
        </ul>
      </Card>
      {editing && <RoleDialog roles={roles} role={editing.role} parentId={editing.parentId} onClose={() => setEditing(null)} />}
      {deleting && <DeleteRoleDialog roles={roles} role={deleting} onClose={() => setDeleting(null)} />}
    </div>
  );
}

function RoleDialog({ roles, role, parentId, onClose }: { roles: AccessRole[]; role?: AccessRole; parentId?: string; onClose: () => void }) {
  const toast = useToast();
  const afterChange = useAfterChange();
  const [name, setName] = useState(role?.name ?? '');
  const [parent, setParent] = useState(role?.parentId ?? parentId ?? '');
  const [peers, setPeers] = useState(role?.shareWithPeers ?? false);
  const top = !!role && !role.parentId;
  const below = role ? new Set(branch(roles, role).map((r) => r.id)) : new Set<string>();
  const save = useMutation({
    mutationFn: () => api(role ? `/admin/access/roles/${role.id}` : '/admin/access/roles', {
      method: role ? 'PUT' : 'POST',
      body: { name: name.trim(), shareWithPeers: peers, ...(top ? {} : { parentId: parent }) },
    }),
    onSuccess: async () => { await afterChange(); toast(role ? `${name.trim()} saved` : `${name.trim()} added`); onClose(); },
  });
  return (
    <Dialog open onClose={onClose} title={role ? `Edit ${role.name}` : 'New role'}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!name.trim() || (!top && !parent)} onClick={() => save.mutate()}>{role ? 'Save role' : 'Add role'}</Button></>}>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label="Role name" required>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        {top ? <p className="text-sm text-slate-500">The top role reports to nobody.</p> : (
          <Field label="Reports to" hint={role ? 'Roles below this one move with it.' : undefined}>
            {(p) => (
              <Select {...p} value={parent} onChange={(e) => setParent(e.target.value)}>
                {roles.filter((r) => !below.has(r.id)).map((r) => <option key={r.id} value={r.id}>{'\u00a0\u00a0'.repeat(depth(r))}{r.name}</option>)}
              </Select>
            )}
          </Field>
        )}
        <Checkbox label={<span><span className="font-medium text-slate-800">Share data with peers</span><span className="block text-xs text-slate-500">Users in this role see each other’s records too (when their profile sees subordinates).</span></span>}
          checked={peers} onChange={(e) => setPeers(e.target.checked)} />
        <ErrorAlert error={save.error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function DeleteRoleDialog({ roles, role, onClose }: { roles: AccessRole[]; role: AccessRole; onClose: () => void }) {
  const toast = useToast();
  const afterChange = useAfterChange();
  const others = roles.filter((r) => r.id !== role.id);
  const [transferTo, setTransferTo] = useState(role.parentId ?? others[0]?.id ?? '');
  const children = roles.filter((r) => r.parentId === role.id);
  const parent = roles.find((r) => r.id === role.parentId);
  const remove = useMutation({
    mutationFn: () => api(`/admin/access/roles/${role.id}`, { method: 'DELETE', query: role.users.length ? { transferTo } : {} }),
    onSuccess: async () => { await afterChange(); toast(`${role.name} deleted`); onClose(); },
  });
  return (
    <Dialog open onClose={onClose} title={`Delete ${role.name}?`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete role</Button></>}>
      <div className="space-y-4 px-5 py-4 text-sm text-slate-600">
        {role.users.length > 0 && (
          <Field label={`Move its ${role.users.length} user${role.users.length === 1 ? '' : 's'} to`}>
            {(p) => <Select {...p} value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>{others.map((r) => <option key={r.id} value={r.id}>{'\u00a0\u00a0'.repeat(depth(r))}{r.name}</option>)}</Select>}
          </Field>
        )}
        {children.length > 0 && <p>{children.map((c) => c.name).join(', ')} will report to {parent?.name}.</p>}
        {!role.users.length && !children.length && <p>No users or roles depend on it.</p>}
        <ErrorAlert error={remove.error} />
      </div>
    </Dialog>
  );
}
