import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Star, Warehouse as WarehouseIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, ErrorAlert, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { STATE_OPTIONS, stateName } from '@/lib/format';

interface Warehouse { id: string; name: string; code: string | null; stateCode: string | null; isDefault: boolean; isActive: boolean }

function WarehouseDialog({ value, onClose }: { value: Warehouse | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ name: value?.name ?? '', code: value?.code ?? '', stateCode: value?.stateCode ?? '', isDefault: value?.isDefault ?? false, isActive: value?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => api(value ? `/admin/warehouses/${value.id}` : '/admin/warehouses', {
      method: value ? 'PATCH' : 'POST',
      body: { name: f.name, code: f.code || null, stateCode: f.stateCode || null, isDefault: f.isDefault, isActive: f.isActive },
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'warehouses'] });
      await queryClient.invalidateQueries({ queryKey: ['warehouses'] });
      toast(value ? 'Warehouse saved' : 'Warehouse added');
      onClose();
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <Dialog open onClose={onClose} title={value ? `Edit ${value.name}` : 'Add warehouse'}>
      <form onSubmit={submit} className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-2">
        <Field label="Name" required className="sm:col-span-2">{(p) => <Input {...p} autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Code" hint="Short code, e.g. BLR-1">{(p) => <Input {...p} maxLength={20} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />}</Field>
        <Field label="State">
          {(p) => (
            <Select {...p} value={f.stateCode} onChange={(e) => setF({ ...f, stateCode: e.target.value })}>
              <option value="">—</option>
              {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </Select>
          )}
        </Field>
        <Checkbox label="Default warehouse for receipts and deliveries" checked={f.isDefault} onChange={(e) => setF({ ...f, isDefault: e.target.checked })} className="sm:col-span-2" />
        {value && <Checkbox label="Active" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} className="sm:col-span-2" />}
        <ErrorAlert error={save.error} className="sm:col-span-2" />
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!f.name.trim()}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function WarehousesPage() {
  const list = useQuery({ queryKey: ['admin', 'warehouses'], queryFn: ({ signal }) => api<Warehouse[]>('/admin/warehouses', { signal }) });
  const [editing, setEditing] = useState<Warehouse | null | 'new'>(null);
  return (
    <div className="max-w-4xl">
      <PageHeader title="Warehouses" description="Where stock is kept. Goods receipts and deliveries move stock in and out of these."
        actions={<Button onClick={() => setEditing('new')}><Plus className="size-4" /> Add warehouse</Button>} />
      <Card>
        {list.isPending ? <Spinner className="m-6" /> : list.error ? <ErrorAlert error={list.error} className="m-4" /> : !list.data.length ? (
          <EmptyState icon={<WarehouseIcon className="size-6" />} title="No warehouses yet" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.map((w) => (
              <li key={w.id} className="flex items-center gap-4 px-5 py-3.5">
                <span className="grid size-10 place-items-center rounded-xl bg-slate-100 text-slate-500"><WarehouseIcon className="size-5" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium text-slate-900">
                    {w.name}
                    {w.isDefault && <Badge tone="brand"><Star className="size-3" aria-hidden /> Default</Badge>}
                    {!w.isActive && <Badge>Inactive</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">{[w.code, w.stateCode && stateName(w.stateCode)].filter(Boolean).join(' · ') || 'No code'}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setEditing(w)}>Edit</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <WarehouseDialog value={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
