import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cloud, Pencil, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Select, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

export interface CloudTenant {
  id: string; accountId: string; provider: 'Microsoft' | 'Google' | 'Other'; name: string | null; directoryId: string | null;
  primaryDomain: string; customDomains: string[]; notes: string | null; isActive: boolean;
  used?: { subscriptions: number; invoices: number; deals: number };
}

/** Tenants of these accounts (an end customer, else the billing account). */
export function useCloudTenants(accountIds: (string | null | undefined)[], enabled = true) {
  const ids = [...new Set(accountIds.filter((x): x is string => !!x))];
  return useQuery({
    queryKey: ['cloud-tenants', ...ids],
    queryFn: ({ signal }) => api<CloudTenant[]>(`/cloud-tenants?${ids.map((i) => `accountId=${i}`).join('&')}`, { signal }),
    enabled: enabled && ids.length > 0,
  });
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Add or change a customer's Microsoft tenant: its tenant (directory) id and domains. */
export function TenantDialog({ accountId, tenant, open, onClose, onSaved }: {
  accountId: string; tenant?: CloudTenant | null; open: boolean; onClose: () => void; onSaved?: (t: CloudTenant) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const blank = { provider: 'Microsoft', name: '', directoryId: '', primaryDomain: '', customDomains: '', notes: '', isActive: true };
  const [v, setV] = useState(blank);
  useEffect(() => {
    if (!open) return;
    setV(tenant ? {
      provider: tenant.provider, name: tenant.name ?? '', directoryId: tenant.directoryId ?? '', primaryDomain: tenant.primaryDomain,
      customDomains: tenant.customDomains.join(', '), notes: tenant.notes ?? '', isActive: tenant.isActive,
    } : blank);
  }, [open, tenant]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => {
      const body = {
        provider: v.provider, name: v.name.trim() || null, directoryId: v.directoryId.trim() || null, primaryDomain: v.primaryDomain,
        customDomains: v.customDomains.split(/[\s,;]+/).map((d) => d.trim()).filter(Boolean), notes: v.notes.trim() || null, isActive: v.isActive,
      };
      return tenant
        ? api<CloudTenant>(`/cloud-tenants/${tenant.id}`, { method: 'PATCH', body })
        : api<CloudTenant>(`/accounts/${accountId}/cloud-tenants`, { method: 'POST', body });
    },
    onSuccess: async (t) => {
      await queryClient.invalidateQueries({ queryKey: ['cloud-tenants'] });
      toast(tenant ? 'Tenant saved' : 'Tenant added');
      onSaved?.(t);
      onClose();
    },
  });
  const fieldErr = (name: string) => {
    const e = save.error;
    if (!(e instanceof ApiError)) return undefined;
    const det = e.details as { path: string; message: string }[] | { fields?: string[] } | undefined;
    if (Array.isArray(det)) return det.find((x) => x.path === name)?.message;
    return det?.fields?.includes(name) ? e.message : undefined;
  };
  const guidBad = !!v.directoryId.trim() && !GUID.test(v.directoryId.trim());
  return (
    <Dialog open={open} onClose={onClose} title={tenant ? 'Edit tenant' : 'Add Microsoft tenant'}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!v.primaryDomain.trim() || guidBad} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-slate-600">Licences are sold on the customer&apos;s tenant. Find the tenant id in the Microsoft Entra admin centre, on the Overview page.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Primary domain" required error={fieldErr('primaryDomain')} hint="e.g. contoso.onmicrosoft.com">
            {(p) => <Input {...p} value={v.primaryDomain} onChange={(e) => setV({ ...v, primaryDomain: e.target.value })} />}
          </Field>
          <Field label="Tenant id" error={fieldErr('directoryId') ?? (guidBad ? 'A tenant id looks like 72f988bf-86f1-41af-91ab-2d7cd011db47' : undefined)}>
            {(p) => <Input {...p} className="font-mono text-xs" value={v.directoryId} onChange={(e) => setV({ ...v, directoryId: e.target.value })} />}
          </Field>
          <Field label="Name">{(p) => <Input {...p} value={v.name} placeholder="Production" onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
          <Field label="Provider">{(p) => (
            <Select {...p} value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })}>
              {['Microsoft', 'Google', 'Other'].map((x) => <option key={x}>{x}</option>)}
            </Select>
          )}</Field>
        </div>
        <Field label="Other domains" hint="Custom domains on the tenant, separated by commas">
          {(p) => <Input {...p} value={v.customDomains} placeholder="contoso.in, contoso.com" onChange={(e) => setV({ ...v, customDomains: e.target.value })} />}
        </Field>
        <Field label="Notes">{(p) => <Textarea {...p} rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
        {tenant && <Checkbox label="Active (can be picked on deals and documents)" checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
        <ErrorAlert error={save.error} />
      </div>
    </Dialog>
  );
}

/** The account's Microsoft tenants, on its page. */
export function CloudTenantsCard({ accountId, canEdit }: { accountId: string; canEdit: boolean }) {
  const q = useCloudTenants([accountId]);
  const [editing, setEditing] = useState<CloudTenant | null | 'new'>(null);
  return (
    <Card>
      <CardHeader title="Microsoft tenants" icon={<Cloud />} description="Tenants this customer's licences are sold on"
        actions={canEdit ? <Button size="sm" variant="outline" onClick={() => setEditing('new')}><Plus className="size-3.5" /> Add tenant</Button> : undefined} />
      <ul className="divide-y divide-slate-100">
        {(q.data ?? []).map((t) => (
          <li key={t.id} className="flex items-start justify-between gap-3 px-5 py-3 text-sm">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                {t.primaryDomain}
                {t.name && <span className="font-normal text-slate-500">{t.name}</span>}
                {t.provider !== 'Microsoft' && <Badge tone="slate">{t.provider}</Badge>}
                {!t.isActive && <Badge tone="slate">Inactive</Badge>}
              </p>
              {t.directoryId && <p className="font-mono text-xs text-slate-500">Tenant id {t.directoryId}</p>}
              {t.customDomains.length > 0 && <p className="text-xs text-slate-500">Also {t.customDomains.join(', ')}</p>}
              {t.used && (t.used.subscriptions || t.used.deals) ? (
                <p className="text-xs text-slate-500">{t.used.subscriptions} subscription{t.used.subscriptions === 1 ? '' : 's'} · {t.used.deals} deal{t.used.deals === 1 ? '' : 's'}</p>
              ) : null}
            </div>
            {canEdit && <Button size="icon" variant="ghost" aria-label={`Edit ${t.primaryDomain}`} onClick={() => setEditing(t)}><Pencil className="size-4 text-slate-400" /></Button>}
          </li>
        ))}
        {q.data && !q.data.length && <li className="px-5 py-3 text-sm text-slate-500">No tenant yet. Add the customer&apos;s Microsoft 365 domain to sell licences on it.</li>}
      </ul>
      <TenantDialog accountId={accountId} open={editing !== null} tenant={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

/**
 * Picks the tenant of the end customer (else of the account). With one active tenant and nothing picked, picks it.
 * A new tenant can be added on the spot.
 */
export function CloudTenantSelect({ control, value, onChange, accountId, endCustomerId, disabled }: {
  control: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };
  value: string | null; onChange: (id: string | null) => void;
  accountId?: string | null; endCustomerId?: string | null; disabled?: boolean;
}) {
  const owner = endCustomerId || accountId || null;
  const q = useCloudTenants([owner]);
  const [adding, setAdding] = useState(false);
  const options = (q.data ?? []).filter((t) => t.isActive || t.id === value);
  useEffect(() => {
    if (!q.data || disabled) return;
    if (value && !q.data.some((t) => t.id === value)) onChange(null);
    else if (!value && options.length === 1 && options[0]!.isActive) onChange(options[0]!.id);
  }, [q.data, owner]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!owner) return <Input {...control} disabled value="" placeholder="Choose the account first" readOnly />;
  return (
    <div className="flex gap-2">
      <Select {...control} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{q.isPending ? 'Loading…' : options.length ? 'No tenant' : 'No tenant on this customer yet'}</option>
        {options.map((t) => <option key={t.id} value={t.id}>{t.primaryDomain}{t.name ? ` · ${t.name}` : ''}{t.directoryId ? ` · ${t.directoryId.slice(0, 8)}…` : ''}</option>)}
      </Select>
      {!disabled && <Button type="button" variant="outline" size="icon" aria-label="Add tenant" onClick={() => setAdding(true)}><Plus className="size-4" /></Button>}
      <TenantDialog accountId={owner} open={adding} onClose={() => setAdding(false)} onSaved={(t) => onChange(t.id)} />
    </div>
  );
}
