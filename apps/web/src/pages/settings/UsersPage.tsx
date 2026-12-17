import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Card, CardHeader, ErrorAlert, PageHeader, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

interface AdminUser {
  id: string; name: string; email: string; status: string; totpEnabled: boolean; lastLoginAt: string | null;
  role: { id: string; name: string }; profile: { id: string; name: string };
}

export function UsersPage() {
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<AdminUser[]>('/admin/users') });
  return (
    <div className="max-w-5xl">
      <PageHeader title="Users" description="People who can sign in, with their role (who they report to) and profile (what they can do)." />
      <ErrorAlert error={users.error} className="mb-4" />
      <Card className="overflow-hidden">
        {users.isPending ? <Spinner className="m-6" /> : (
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">Name</th><th className="px-4 py-2.5 text-left font-medium">Role</th>
                <th className="px-4 py-2.5 text-left font-medium">Profile</th><th className="px-4 py-2.5 text-left font-medium">2FA</th>
                <th className="px-4 py-2.5 text-left font-medium">Last sign-in</th><th className="px-4 py-2.5 text-left font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.data?.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-2.5"><p className="font-medium text-slate-900">{u.name}</p><p className="text-xs text-slate-500">{u.email}</p></td>
                  <td className="px-4 py-2.5">{u.role.name}</td>
                  <td className="px-4 py-2.5">{u.profile.name}</td>
                  <td className="px-4 py-2.5">{u.totpEnabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}</td>
                  <td className="px-4 py-2.5 text-slate-600">{formatDateTime(u.lastLoginAt)}</td>
                  <td className="px-4 py-2.5"><Badge tone={u.status === 'ACTIVE' ? 'green' : 'red'}>{u.status.toLowerCase()}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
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
