import { validateGstin } from '@crm/gst';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Users } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, Checkbox, Dialog, ErrorAlert, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { stateName } from '@/lib/format';

interface Entity {
  id: string; code: string; legalName: string; tradeName: string | null; gstin: string; stateCode: string; pan: string;
  addressLine1: string; city: string; pincode: string; isActive: boolean; einvoiceEnabled: boolean; lutNumber: string | null;
}
interface AdminUser { id: string; name: string; email: string; status: string }

function NewEntityDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ code: '', legalName: '', gstin: '', addressLine1: '', city: '', pincode: '' });
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));
  const g = f.gstin.length === 15 ? validateGstin(f.gstin) : null;
  const create = useMutation({
    mutationFn: () => api('/admin/issuing-entities', { method: 'POST', body: f }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['admin', 'entities'] }); toast('GSTIN added'); onClose(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const placed = ['code', 'gstin', 'legalName', 'addressLine1', 'city', 'pincode'];
  return (
    <Dialog open={open} onClose={onClose} title="Add company GSTIN">
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-2">
        <Field label="Code" required error={fe.code} hint="1–4 letters used in document numbers, e.g. MH">{(p) => <Input {...p} maxLength={4} value={f.code} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />}</Field>
        <Field label="GSTIN" required error={g && !g.valid ? 'Not a valid GSTIN' : fe.gstin} hint={g?.valid ? `${stateName(g.stateCode)} · PAN ${g.pan}` : undefined}>
          {(p) => <Input {...p} maxLength={15} className="font-mono uppercase" value={f.gstin} onChange={(e) => set('gstin', e.target.value.toUpperCase())} />}
        </Field>
        <Field label="Legal name" required error={fe.legalName} className="sm:col-span-2">{(p) => <Input {...p} value={f.legalName} onChange={(e) => set('legalName', e.target.value)} />}</Field>
        <Field label="Address" required error={fe.addressLine1} className="sm:col-span-2">{(p) => <Input {...p} value={f.addressLine1} onChange={(e) => set('addressLine1', e.target.value)} />}</Field>
        <Field label="City" required error={fe.city}>{(p) => <Input {...p} value={f.city} onChange={(e) => set('city', e.target.value)} />}</Field>
        <Field label="PIN code" required error={fe.pincode}>{(p) => <Input {...p} inputMode="numeric" maxLength={6} value={f.pincode} onChange={(e) => set('pincode', e.target.value.replace(/\D/g, ''))} />}</Field>
        {(!Object.keys(fe).length || Object.keys(fe).some((k) => !placed.includes(k))) && <ErrorAlert error={create.error} className="sm:col-span-2" />}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending} disabled={!g?.valid || !f.code || !f.legalName || !f.addressLine1 || !f.city || f.pincode.length !== 6}>Add</Button>
        </div>
      </form>
    </Dialog>
  );
}

function GrantDialog({ entity, onClose }: { entity: Entity; onClose: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ['admin', 'entities', entity.id], queryFn: () => api<Entity & { userIds: string[] }>(`/admin/issuing-entities/${entity.id}`) });
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<AdminUser[]>('/admin/users') });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const current = chosen ?? new Set(detail.data?.userIds ?? []);
  const save = useMutation({
    mutationFn: () => api(`/admin/issuing-entities/${entity.id}/users`, { method: 'PUT', body: { userIds: [...current] } }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['admin', 'entities'] }); await queryClient.invalidateQueries({ queryKey: ['issuing-entities'] }); toast('Access saved'); onClose(); },
  });
  return (
    <Dialog open onClose={onClose} title={`Who can issue from ${entity.code} · ${entity.gstin}`}>
      <div className="space-y-3 px-5 py-4">
        {detail.isPending || users.isPending ? <Spinner /> : users.error ? <ErrorAlert error={users.error} /> : (
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {users.data!.filter((u) => u.status === 'ACTIVE').map((u) => (
              <Checkbox key={u.id} label={<span>{u.name} <span className="text-slate-500">· {u.email}</span></span>} checked={current.has(u.id)}
                onChange={(e) => { const n = new Set(current); if (e.target.checked) n.add(u.id); else n.delete(u.id); setChosen(n); }} />
            ))}
          </div>
        )}
        <ErrorAlert error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** The organisation's GSTINs: quotes, orders and invoices are issued from one of these. */
export function EntitiesPage() {
  const list = useQuery({ queryKey: ['admin', 'entities'], queryFn: () => api<Entity[]>('/admin/issuing-entities') });
  const [adding, setAdding] = useState(false);
  const [granting, setGranting] = useState<Entity | null>(null);
  return (
    <div className="max-w-5xl">
      <PageHeader title="Company GSTINs" description="Each GSTIN has its own document number series. Users can issue only from the GSTINs granted to them."
        actions={<Button onClick={() => setAdding(true)}><Plus className="size-4" /> Add GSTIN</Button>} />
      <ErrorAlert error={list.error} className="mb-4" />
      <Card className="overflow-hidden">
        {list.isPending ? <Spinner className="m-6" /> : !list.data?.length ? <p className="p-6 text-sm text-slate-500">No GSTINs yet. Add one to start issuing quotes and invoices.</p> : (
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
              <tr><th className="px-4 py-2.5 text-left font-medium">Code</th><th className="px-4 py-2.5 text-left font-medium">GSTIN</th><th className="px-4 py-2.5 text-left font-medium">Legal name</th><th className="px-4 py-2.5 text-left font-medium">State</th><th className="px-4 py-2.5" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((e) => (
                <tr key={e.id}>
                  <td className="px-4 py-2.5 font-semibold">{e.code}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{e.gstin}</td>
                  <td className="px-4 py-2.5">{e.legalName} {!e.isActive && <Badge tone="red">Inactive</Badge>}</td>
                  <td className="px-4 py-2.5">{stateName(e.stateCode)}</td>
                  <td className="px-4 py-2.5 text-right"><Button variant="ghost" size="sm" onClick={() => setGranting(e)}><Users className="size-4" /> Users</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {adding && <NewEntityDialog open={adding} onClose={() => setAdding(false)} />}
      {granting && <GrantDialog entity={granting} onClose={() => setGranting(null)} />}
    </div>
  );
}
