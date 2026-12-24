import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MousePointerClick } from 'lucide-react';
import { useState } from 'react';
import { Badge, Card, Checkbox, ErrorAlert, PageHeader, Select, Spinner } from '@/components/ui';
import { useToast } from '@/components/Toast';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export interface ButtonRule { button: string; label: string; everyone: boolean; profileIds: string[] }
interface ModuleButtons { module: string; label: string; buttons: ButtonRule[] }
interface Profile { id: string; name: string }

type Mode = 'all' | 'none' | 'profiles';
const modeOf = (r: ButtonRule): Mode => (r.everyone ? 'none' : r.profileIds.length ? 'profiles' : 'all');

/** One button's rule: shown to everyone, to no one, or hidden for the ticked profiles. */
export function ButtonRow({ rule, profiles, saving, onSave }: {
  rule: ButtonRule; profiles: Profile[]; saving: boolean; onSave: (body: { everyone: boolean; profileIds: string[] }) => void;
}) {
  const [mode, setMode] = useState<Mode>(modeOf(rule));
  const [picked, setPicked] = useState<string[]>(rule.profileIds);
  const choose = (m: Mode) => {
    setMode(m);
    if (m === 'all') onSave({ everyone: false, profileIds: [] });
    if (m === 'none') onSave({ everyone: true, profileIds: [] });
    if (m === 'profiles' && picked.length) onSave({ everyone: false, profileIds: picked });
  };
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...picked, id] : picked.filter((p) => p !== id);
    setPicked(next);
    onSave({ everyone: false, profileIds: next });
  };
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
          {rule.label}
          {mode === 'none' && <Badge tone="red">Off for everyone</Badge>}
          {mode === 'profiles' && picked.length > 0 && <Badge tone="amber">Off for {picked.length} profile{picked.length === 1 ? '' : 's'}</Badge>}
          {saving && <Spinner />}
        </p>
        <div className="w-56">
          <Select aria-label={`${rule.label} shows to`} value={mode} onChange={(e) => choose(e.target.value as Mode)}>
            <option value="all">Show to everyone</option>
            <option value="none">Hide from everyone</option>
            <option value="profiles" disabled={!profiles.length}>Hide from some profiles</option>
          </Select>
        </div>
      </div>
      {mode === 'profiles' && (
        <fieldset className="mt-2">
          <legend className="text-xs text-slate-500">Hide from people with these profiles</legend>
          <div className="mt-1 grid grid-cols-1 gap-1 rounded-lg border border-slate-200 p-2 sm:grid-cols-3">
            {profiles.map((p) => <Checkbox key={p.id} label={p.name} checked={picked.includes(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} />)}
          </div>
        </fieldset>
      )}
    </li>
  );
}

/** Settings → Buttons: turn a module's buttons off for everyone or some profiles, e.g. New on quotes for a while. */
export function ButtonsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { hasSystem, reload } = useAuth();
  const [module, setModule] = useState('QUOTE');
  const list = useQuery({ queryKey: ['admin-button-rules'], queryFn: ({ signal }) => api<ModuleButtons[]>('/admin/button-rules', { signal }) });
  const profiles = useQuery({
    queryKey: ['admin', 'access', 'profiles'], enabled: hasSystem('profiles.manage'),
    queryFn: ({ signal }) => api<Profile[]>('/admin/access/profiles', { signal }),
  });
  const save = useMutation({
    mutationFn: ({ button, body }: { button: string; body: { everyone: boolean; profileIds: string[] } }) =>
      api<ButtonRule>(`/admin/button-rules/${module}/${button}`, { method: 'PUT', body }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-button-rules'] }),
        queryClient.invalidateQueries({ queryKey: ['meta'] }),
        reload(),
      ]);
      toast('Saved');
    },
  });
  const current = list.data?.find((m) => m.module === module) ?? list.data?.[0];

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        icon={<MousePointerClick />}
        title="Buttons"
        description="Hide a module's buttons from everyone or from some profiles, e.g. New on quotes so quotes start from deals. Permissions still decide what people may do."
      />
      <div className="mb-4 w-56">
        <Select aria-label="Module" value={current?.module ?? module} onChange={(e) => setModule(e.target.value)}>
          {(list.data ?? []).map((m) => <option key={m.module} value={m.module}>{m.label}</option>)}
        </Select>
      </div>
      <ErrorAlert error={list.error ?? save.error} className="mb-4" />
      <Card className="overflow-hidden">
        {list.isPending ? <div className="p-8 text-center"><Spinner /></div> : (
          <ul className="divide-y divide-slate-100">
            {current?.buttons.map((b) => (
              <ButtonRow key={`${current.module}:${b.button}`} rule={b} profiles={profiles.data ?? []}
                saving={save.isPending && save.variables?.button === b.button}
                onSave={(body) => save.mutate({ button: b.button, body })} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
