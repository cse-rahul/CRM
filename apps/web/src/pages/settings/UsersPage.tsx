import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailPlus, MoreHorizontal, Pencil, Send, UserCheck, UserMinus, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import {
  Avatar, Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Field, Input, Menu, MenuItem, Notice, PageHeader, ProgressBar, Select, Spinner,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useOrgSubscription } from './SubscriptionPage';

interface AdminUser {
  id: string; name: string; email: string; status: 'ACTIVE' | 'INVITED' | 'DISABLED' | string; totpEnabled: boolean; lastLoginAt: string | null;
  role: { id: string; name: string }; profile: { id: string; name: string };
}
interface Ownership { total: number; modules: { module: string; label: string; count: number }[] }

const STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'slate' }> = {
  ACTIVE: { label: 'Active', tone: 'green' }, INVITED: { label: 'Invited', tone: 'amber' }, DISABLED: { label: 'Deactivated', tone: 'slate' },
};

function useRolesAndProfiles(enabled: boolean) {
  const roles = useQuery({ queryKey: ['admin', 'roles'], queryFn: () => api<Role[]>('/admin/roles'), enabled });
  const profiles = useQuery({ queryKey: ['admin', 'profiles'], queryFn: () => api<Profile[]>('/admin/profiles'), enabled });
  return { roles: roles.data ?? [], profiles: profiles.data ?? [], error: roles.error ?? profiles.error };
}

function useRefreshUsers() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'users'] }), qc.invalidateQueries({ queryKey: ['admin', 'subscription'] })]);
}

function UserDialog({ user, onClose }: { user?: AdminUser; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefreshUsers();
  const { roles, profiles, error } = useRolesAndProfiles(true);
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [roleId, setRoleId] = useState(user?.role.id ?? '');
  const [profileId, setProfileId] = useState(user?.profile.id ?? '');
  const save = useMutation({
    mutationFn: (ids: { roleId: string; profileId: string }) => (user
      ? api(`/admin/users/${user.id}`, { method: 'PATCH', body: { name, ...ids } })
      : api('/admin/users', { method: 'POST', body: { name, email, ...ids } })),
    onSuccess: async () => { await refresh(); toast(user ? 'User updated' : `Invitation sent to ${email}`); onClose(); },
  });
  const fieldErrors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const fieldError = (path: string) => fieldErrors[path];
  const r = roleId || roles.find((x) => x.parentId)?.id || roles[0]?.id || '';
  const p = profileId || profiles.find((x) => x.name !== 'Administrator')?.id || profiles[0]?.id || '';

  return (
    <Dialog open onClose={onClose} title={user ? `Edit ${user.name}` : 'Invite a user'}
      description={user ? undefined : 'They get an email to choose a password. An invited user takes a licence until you deactivate them.'}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!name.trim() || (!user && !email.trim()) || !r || !p}
            onClick={() => save.mutate({ roleId: r, profileId: p })}>
            {user ? 'Save' : <><Send className="size-4" /> Send invitation</>}
          </Button>
        </>
      )}>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => e.preventDefault()}>
        <ErrorAlert error={error} />
        <Field label="Name" required error={fieldError('name')}>{(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        {!user && <Field label="Work email" required error={fieldError('email')}>{(f) => <Input {...f} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Role" hint="Whose records they see">
            {(f) => <Select {...f} value={r} onChange={(e) => setRoleId(e.target.value)}>{roles.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
          </Field>
          <Field label="Profile" hint="What they can do">
            {(f) => <Select {...f} value={p} onChange={(e) => setProfileId(e.target.value)}>{profiles.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
          </Field>
        </div>
        {save.error instanceof ApiError && save.error.code === 'NO_FREE_LICENCE'
          ? <Notice tone="amber" title="No free licence">{save.error.message}</Notice>
          : <ErrorAlert error={Object.keys(fieldErrors).length ? null : save.error} />}
      </form>
    </Dialog>
  );
}

function DeactivateDialog({ user, users, onClose }: { user: AdminUser; users: AdminUser[]; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefreshUsers();
  const owned = useQuery({ queryKey: ['admin', 'ownership', user.id], queryFn: () => api<Ownership>(`/admin/users/${user.id}/ownership`) });
  const others = users.filter((u) => u.id !== user.id && u.status === 'ACTIVE');
  const [transferTo, setTransferTo] = useState('');
  const run = useMutation({
    mutationFn: () => api<{ transferred: number }>(`/admin/users/${user.id}/deactivate`, { method: 'POST', body: transferTo ? { transferTo } : {} }),
    onSuccess: async (r) => {
      await refresh();
      toast(`${user.name} deactivated${r.transferred ? `; ${r.transferred} record${r.transferred === 1 ? '' : 's'} handed over` : ''}. A licence is free.`);
      onClose();
    },
  });
  const total = owned.data?.total ?? 0;

  return (
    <Dialog open onClose={onClose} title={`Deactivate ${user.name}?`}
      description="They are signed out everywhere and can no longer sign in. Their licence is freed for someone else. Nothing is deleted, and you can reactivate them later."
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" loading={run.isPending} onClick={() => run.mutate()}><UserMinus className="size-4" /> Deactivate</Button>
        </>
      )}>
      <div className="space-y-4 px-5 py-4">
        {owned.isPending ? <Spinner label="Counting their records" /> : total === 0 ? (
          <p className="text-sm text-slate-600">{user.name} owns no records.</p>
        ) : (
          <>
            <div>
              <p className="text-sm font-medium text-slate-900">{user.name} owns {total} record{total === 1 ? '' : 's'}</p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {owned.data!.modules.map((m) => <li key={m.module}><Badge>{m.label}: {m.count}</Badge></li>)}
              </ul>
            </div>
            <Field label="Hand their records to" hint="Leave as it is to keep them under the deactivated user">
              {(f) => (
                <Select {...f} value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
                  <option value="">Keep with {user.name}</option>
                  {others.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
              )}
            </Field>
          </>
        )}
        <ErrorAlert error={owned.error ?? run.error} />
      </div>
    </Dialog>
  );
}

export function UsersPage() {
  const { user: me } = useAuth();
  const toast = useToast();
  const refresh = useRefreshUsers();
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<AdminUser[]>('/admin/users') });
  const sub = useOrgSubscription();
  const [dialog, setDialog] = useState<null | { kind: 'invite' } | { kind: 'edit' | 'deactivate'; user: AdminUser }>(null);
  const [filter, setFilter] = useState<'all' | 'ACTIVE' | 'INVITED' | 'DISABLED'>('all');
  const act = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'activate' | 'resend-invite' }) => api<{ status?: string }>(`/admin/users/${id}/${kind}`, { method: 'POST' }),
    onSuccess: async (r, v) => { await refresh(); toast(v.kind === 'resend-invite' ? 'Invitation sent again' : r?.status === 'INVITED' ? 'Reactivated; a new invitation was sent' : 'User reactivated'); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Something went wrong', 'error'),
  });
  const lic = sub.data?.licences;
  const full = !!lic && lic.available <= 0;
  const rows = (users.data ?? []).filter((u) => filter === 'all' || u.status === filter);
  const count = (s: string) => (users.data ?? []).filter((u) => u.status === s).length;

  return (
    <div className="max-w-5xl space-y-5">
      <PageHeader title="Users" icon={<Users />} description="Invite people, change their role and profile, and deactivate those who leave to free their licence."
        actions={<Button disabled={full} title={full ? 'All licences are in use' : undefined} onClick={() => setDialog({ kind: 'invite' })}><UserPlus className="size-4" /> Invite user</Button>} />

      {lic && (
        <Card className="flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4">
          <div className="min-w-48 flex-1">
            <div className="flex items-baseline justify-between text-sm">
              <span className="font-medium text-slate-900">{lic.used} of {lic.total} licences in use</span>
              <span className={cn('text-xs', full ? 'text-red-600' : 'text-slate-500')}>{lic.available} available</span>
            </div>
            <ProgressBar className="mt-2" value={lic.total ? (lic.used / lic.total) * 100 : 0} tone={full ? 'red' : lic.used / lic.total >= 0.8 ? 'amber' : 'brand'} label="Licences in use" />
          </div>
          <Link to="/settings/subscription" className="text-xs font-medium text-brand-600 hover:underline">{sub.data!.planLabel} plan · details</Link>
        </Card>
      )}
      {full && <Notice tone="amber" title="All licences are in use">Deactivate a user who has left to free a licence, or ask your Nimit360 account manager for more.</Notice>}

      <ErrorAlert error={users.error} />
      <Card className="overflow-hidden">
        <CardHeader title="People" actions={(
          <div className="flex gap-1" role="group" aria-label="Filter users">
            {([['all', 'All', users.data?.length ?? 0], ['ACTIVE', 'Active', count('ACTIVE')], ['INVITED', 'Invited', count('INVITED')], ['DISABLED', 'Deactivated', count('DISABLED')]] as const).map(([k, l, n]) => (
              <Button key={k} size="xs" variant={filter === k ? 'soft' : 'ghost'} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l} <span className="text-slate-400">{n}</span></Button>
            ))}
          </div>
        )} />
        {users.isPending ? <Spinner className="m-6" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-slate-200 bg-slate-50 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">Name</th><th className="px-4 py-2.5 text-left font-medium">Role</th>
                  <th className="px-4 py-2.5 text-left font-medium">Profile</th><th className="px-4 py-2.5 text-left font-medium">Last sign-in</th>
                  <th className="px-4 py-2.5 text-left font-medium">Status</th><th className="w-10 px-2 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((u) => {
                  const st = STATUS[u.status] ?? { label: u.status.toLowerCase(), tone: 'slate' as const };
                  const self = u.id === me?.id;
                  return (
                    <tr key={u.id} className={cn(u.status === 'DISABLED' && 'text-slate-400')}>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <Avatar name={u.name} size="sm" />
                          <div className="min-w-0">
                            <p className={cn('font-medium', u.status === 'DISABLED' ? 'text-slate-500' : 'text-slate-900')}>{u.name}{self && <span className="ml-1.5 text-xs font-normal text-slate-400">(you)</span>}</p>
                            <p className="text-xs text-slate-500">{u.email}{u.totpEnabled && ' · 2FA'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">{u.role.name}</td>
                      <td className="px-4 py-2.5">{u.profile.name}</td>
                      <td className="px-4 py-2.5 text-slate-600">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never'}</td>
                      <td className="px-4 py-2.5"><Badge tone={st.tone} dot>{st.label}</Badge></td>
                      <td className="px-2 py-2.5 text-right">
                        <Menu button={(toggle) => <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.name}`} onClick={toggle}><MoreHorizontal className="size-4" /></Button>}>
                          {(close) => (
                            <>
                              <MenuItem icon={<Pencil />} onClick={() => { close(); setDialog({ kind: 'edit', user: u }); }}>Edit role and profile</MenuItem>
                              {u.status === 'INVITED' && <MenuItem icon={<MailPlus />} onClick={() => { close(); act.mutate({ id: u.id, kind: 'resend-invite' }); }}>Resend invitation</MenuItem>}
                              {u.status === 'DISABLED' && (
                                <MenuItem icon={<UserCheck />} hint={full ? 'No free licence' : undefined} onClick={() => { close(); act.mutate({ id: u.id, kind: 'activate' }); }}>Reactivate</MenuItem>
                              )}
                              {u.status !== 'DISABLED' && !self && (
                                <MenuItem danger icon={<UserMinus />} onClick={() => { close(); setDialog({ kind: 'deactivate', user: u }); }}>Deactivate and free licence</MenuItem>
                              )}
                            </>
                          )}
                        </Menu>
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No users here.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {dialog?.kind === 'invite' && <UserDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <UserDialog user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'deactivate' && <DeactivateDialog user={dialog.user} users={users.data ?? []} onClose={() => setDialog(null)} />}
    </div>
  );
}

interface ModulePermission { module: string; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean; canImport: boolean; canExport: boolean; viewScope: string; editScope: string }
interface Profile {
  id: string; name: string; description: string | null; systemPermissions: string[]; isSystem: boolean;
  modules: ModulePermission[]; fields: { module: string; field: string; access: string }[]; _count: { users: number };
}
interface Role { id: string; name: string; path: string; parentId: string | null }

const SCOPE: Record<string, string> = { ALL: 'All', OWN: 'Own', SUBORDINATES: 'Own + reports', TEAM: 'Team', TERRITORY: 'Territory', NONE: '—' };

export function ProfilesPage() {
  const { hasSystem } = useAuth();
  const profiles = useQuery({ queryKey: ['admin', 'profiles'], queryFn: () => api<Profile[]>('/admin/profiles') });
  const roles = useQuery({ queryKey: ['admin', 'roles'], queryFn: () => api<Role[]>('/admin/roles'), enabled: hasSystem('users.manage') });
  const [selected, setSelected] = useState<string | null>(null);
  const profile = profiles.data?.find((p) => p.id === (selected ?? profiles.data?.[0]?.id));
  const yes = (b: boolean) => (b ? '✓' : '');

  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Profiles and roles" description="Profiles decide what people can do in each module; roles decide whose records they see." />
      <ErrorAlert error={profiles.error} />
      {profiles.isPending ? <Spinner /> : (
        <div className="grid gap-5 lg:grid-cols-[14rem_1fr]">
          <Card className="h-fit p-2">
            {profiles.data?.map((p) => (
              <button key={p.id} type="button" onClick={() => setSelected(p.id)}
                className={cn('flex w-full cursor-pointer items-center justify-between rounded-md px-3 py-2 text-left text-sm', profile?.id === p.id ? 'bg-brand-50 font-medium text-brand-700' : 'hover:bg-slate-50')}>
                {p.name}<span className="text-xs text-slate-500">{p._count.users}</span>
              </button>
            ))}
          </Card>
          {profile && (
            <div className="space-y-5">
              <Card>
                <CardHeader title={`${profile.name}: module access`} />
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-600">
                      <tr>{['Module', 'View', 'Create', 'Edit', 'Delete', 'Import', 'Export', 'Sees', 'Edits'].map((h) => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {profile.modules.map((m) => (
                        <tr key={m.module}>
                          <td className="px-3 py-1.5 font-medium">{m.module}</td>
                          <td className="px-3 py-1.5">{yes(m.canView)}</td><td className="px-3 py-1.5">{yes(m.canCreate)}</td><td className="px-3 py-1.5">{yes(m.canEdit)}</td>
                          <td className="px-3 py-1.5">{yes(m.canDelete)}</td><td className="px-3 py-1.5">{yes(m.canImport)}</td><td className="px-3 py-1.5">{yes(m.canExport)}</td>
                          <td className="px-3 py-1.5">{SCOPE[m.viewScope] ?? m.viewScope}</td><td className="px-3 py-1.5">{SCOPE[m.editScope] ?? m.editScope}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
              <Card>
                <CardHeader title="Special permissions and field rules" />
                <div className="space-y-3 px-5 py-4 text-sm">
                  <div className="flex flex-wrap gap-1.5">{profile.systemPermissions.length ? profile.systemPermissions.map((s) => <Badge key={s} tone="brand">{s}</Badge>) : <span className="text-slate-500">None</span>}</div>
                  {profile.fields.length > 0 && (
                    <ul className="space-y-1">
                      {profile.fields.map((f) => <li key={`${f.module}.${f.field}`}><span className="font-mono text-xs">{f.module}.{f.field}</span> · {f.access.toLowerCase()}</li>)}
                    </ul>
                  )}
                </div>
              </Card>
            </div>
          )}
        </div>
      )}
      {roles.data && (
        <Card>
          <CardHeader title="Role hierarchy" />
          <ul className="space-y-1 px-5 py-4 text-sm">
            {roles.data.map((r) => (
              <li key={r.id} style={{ paddingLeft: `${(r.path.split('/').length - 1) * 1.25}rem` }}>{r.name} <span className="text-xs text-slate-400">{r.path}</span></li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
