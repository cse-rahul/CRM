import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight, Boxes, CalendarClock, FileClock, History, PackageCheck, Plus, Receipt, Repeat, ShoppingCart, SlidersHorizontal, Truck,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import {
  Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Notice, Select, Spinner, Textarea,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate, inr } from '@/lib/format';
import type { ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

// ───────────── Shared shapes and queries ─────────────

interface Warehouse { id: string; name: string; code: string | null; isDefault: boolean; isActive: boolean }
interface StockRow {
  productId: string; name: string; code: string | null; unit: string | null; trackSerial: boolean; onHand: string; reorderLevel: string | null;
  low: boolean; purchasePrice: string | null; value: string | null; warehouses: { id: string; name: string; onHand: string }[];
}
interface Movement {
  id: string; kind: string; quantity: string; balance: string; movementDate: string; reason: string | null; serials: string[];
  refType: string | null; refId: string | null; refNumber: string | null; product: { id: string; name: string }; warehouse: { id: string; name: string };
}
interface DocLineRow {
  id: string; description: string; productId: string | null; product: { id: string; name: string } | null; isService: boolean;
  quantity: string; unit: string | null; deliveredQty?: string; receivedQty?: string;
}
interface Receipt {
  id: string; number: string; receivedDate?: string; deliveryDate?: string; notes: string | null; warehouse: { id: string; name: string };
  lines: { id: string; quantity: string; serials: string[]; product: { id: string; name: string } | null }[];
}
interface Subscription {
  id: string; name: string; status: string; quantity: string; unitPrice: string; billingFrequency: string; termStart: string; termEnd: string;
  currentPeriodStart: string; currentPeriodEnd: string; nextBillingDate: string | null; product?: { id: string; name: string } | null;
}
interface PreviewItem {
  subscriptionId: string; name: string; product: string; currentQuantity: string; addQuantity: string; newQuantity: string; unitPrice: string;
  billingFrequency: string; termEnd: string; periodStart: string; periodEnd: string; serviceStart: string; days: number; periodDays: number;
  factor: string; amount: string; laterPeriods: number;
}

const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const qty = (v: unknown) => Number(v ?? 0);

export function useWarehouses(enabled = true) {
  return useQuery({ queryKey: ['warehouses'], queryFn: ({ signal }) => api<Warehouse[]>('/warehouses', { signal }), enabled, staleTime: 5 * 60_000 });
}

function useStock(productIds: string[], enabled = true) {
  return useQuery({
    queryKey: ['inventory', 'stock', 'products', productIds],
    queryFn: async ({ signal }) => {
      const rows = await Promise.all(productIds.map((id) => api<StockRow[]>('/inventory/stock', { query: { productId: id }, signal })));
      return new Map(rows.flat().map((r) => [r.productId, r]));
    },
    enabled: enabled && productIds.length > 0,
  });
}

function WarehouseSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const wh = useWarehouses();
  return (
    <Field label="Warehouse">
      {(p) => (
        <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}>
          {!value && <option value="">Default warehouse</option>}
          {(wh.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}{w.isDefault ? ' (default)' : ''}</option>)}
        </Select>
      )}
    </Field>
  );
}

function useRefresh() {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['records'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['feature'] }),
    ]);
  };
}

// ───────────── Licence add-on (pro-rata, co-terminous) ─────────────

export function AddLicencesDialog({ open, onClose, subscriptions, salesOrderId }: {
  open: boolean; onClose: () => void; subscriptions: Subscription[]; salesOrderId?: string;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefresh();
  const active = subscriptions.filter((s) => s.status === 'Active');
  const [effectiveDate, setEffectiveDate] = useState(todayIst());
  const [quantities, setQuantities] = useState<Record<string, string>>(() => (active.length === 1 ? { [active[0]!.id]: '1' } : {}));
  const [customerPo, setCustomerPo] = useState('');
  const [confirm, setConfirm] = useState(true);
  const items = Object.entries(quantities).filter(([, q]) => Number(q) > 0).map(([subscriptionId, quantity]) => ({ subscriptionId, quantity }));
  const key = JSON.stringify({ items, effectiveDate });
  const preview = useQuery({
    queryKey: ['feature', 'add-on-preview', key],
    queryFn: ({ signal }) => api<{ effectiveDate: string; items: PreviewItem[] }>('/subscriptions/add-on/preview', { method: 'POST', body: { items, effectiveDate }, signal }),
    enabled: open && items.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => api<RecordRow>('/subscriptions/add-on', {
      method: 'POST',
      body: { items, effectiveDate, ...(salesOrderId ? { salesOrderId } : {}), ...(customerPo ? { customerPoNumber: customerPo } : {}), confirm },
    }),
    onSuccess: async (order) => {
      await refresh();
      toast(confirm ? 'Add-on order confirmed and licences added' : 'Draft add-on order created');
      onClose();
      navigate(`/sales-orders/${order.id}`);
    },
  });
  const total = (preview.data?.items ?? []).reduce((a, i) => a + Number(i.amount), 0);

  return (
    <Dialog open={open} onClose={onClose} className="max-w-3xl" title="Add licences"
      description="Same price, same end date. The add-on is billed pro-rata from the start date to the end of the current billing period; later periods bill the new total."
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={create.isPending} disabled={!items.length || !preview.data} onClick={() => create.mutate()}>
            <Plus className="size-4" /> {confirm ? 'Create and confirm order' : 'Create draft order'}
          </Button>
        </>
      )}
    >
      <div className="space-y-5 px-5 py-4">
        {!active.length ? <Notice tone="amber">No active licences to add to.</Notice> : (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Start date" hint="Licences are added from this day">{(p) => <Input {...p} type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />}</Field>
              <Field label="Customer PO number">{(p) => <Input {...p} value={customerPo} onChange={(e) => setCustomerPo(e.target.value)} />}</Field>
              <div className="flex items-end pb-2"><Checkbox label="Confirm the order now" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /></div>
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Licence</th>
                    <th className="px-3 py-2 text-right font-medium">Current</th>
                    <th className="px-3 py-2 text-right font-medium">Add</th>
                    <th className="px-3 py-2 text-left font-medium">Ends</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {active.map((s) => (
                    <tr key={s.id}>
                      <td className="px-3 py-2">
                        <p className="font-medium text-slate-900">{s.name}</p>
                        <p className="text-xs text-slate-500">{inr(s.unitPrice)} · {s.billingFrequency}</p>
                      </td>
                      <td className="px-3 py-2 text-right tabular">{qty(s.quantity)}</td>
                      <td className="px-3 py-2 text-right">
                        <Input aria-label={`Licences to add to ${s.name}`} inputMode="decimal" className="ml-auto h-8 w-24 text-right"
                          value={quantities[s.id] ?? ''} placeholder="0"
                          onChange={(e) => setQuantities((q) => ({ ...q, [s.id]: e.target.value.replace(/[^\d.]/g, '') }))} />
                      </td>
                      <td className="px-3 py-2 text-slate-600">{formatCalendarDate(s.termEnd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.isFetching && !preview.data && <Spinner label="Working out the pro-rata amount" />}
            <ErrorAlert error={preview.error} />
            {preview.data && items.length > 0 && (
              <div className="rounded-xl border border-brand-200/70 bg-brand-50/50 p-4">
                <p className="mb-3 text-xs font-semibold tracking-wide text-brand-700 uppercase">Pro-rata preview</p>
                <ul className="space-y-3">
                  {preview.data.items.map((i) => (
                    <li key={i.subscriptionId} className="flex flex-wrap items-start justify-between gap-3 text-sm">
                      <div>
                        <p className="font-medium text-slate-900">{i.name}: {qty(i.currentQuantity)} → {qty(i.newQuantity)}</p>
                        <p className="text-xs text-slate-600">
                          {qty(i.addQuantity)} × {inr(i.unitPrice)} × {i.days}/{i.periodDays} days ({formatCalendarDate(i.serviceStart)} to {formatCalendarDate(i.periodEnd)})
                        </p>
                        {i.laterPeriods > 0 && <p className="text-xs text-slate-500">Then {i.laterPeriods} more period{i.laterPeriods === 1 ? '' : 's'} at the new total, ending {formatCalendarDate(i.termEnd)}</p>}
                      </div>
                      <p className="font-semibold text-slate-900 tabular">{inr(i.amount)}</p>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex justify-between border-t border-brand-200/70 pt-2 text-sm">
                  <span className="text-slate-600">Taxable value now (GST added on the order)</span>
                  <span className="font-semibold text-slate-900 tabular">{inr(total.toFixed(2))}</span>
                </div>
              </div>
            )}
            <ErrorAlert error={create.error} />
          </>
        )}
      </div>
    </Dialog>
  );
}

// ───────────── Receive goods (purchase order) ─────────────

function SerialInput({ value, onChange, count }: { value: string; onChange: (v: string) => void; count: number }) {
  const n = value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).length;
  return (
    <div>
      <Textarea aria-label="Serial numbers" className="min-h-16 font-mono text-xs" placeholder="One serial number per line" value={value} onChange={(e) => onChange(e.target.value)} />
      <p className={cn('mt-1 text-xs', n === count ? 'text-emerald-700' : 'text-slate-500')}>{n} of {count} serial numbers</p>
    </div>
  );
}

export function ReceiveDialog({ open, onClose, row }: { open: boolean; onClose: () => void; row: RecordRow }) {
  const toast = useToast();
  const refresh = useRefresh();
  const lines = ((row.lines as DocLineRow[] | undefined) ?? []).filter((l) => l.productId && !l.isService && qty(l.quantity) > qty(l.receivedQty));
  const stock = useStock([...new Set(lines.map((l) => l.productId!))], open);
  const [warehouseId, setWarehouseId] = useState(String(row.warehouseId ?? ''));
  const [date, setDate] = useState(todayIst());
  const [notes, setNotes] = useState('');
  const [q, setQ] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(qty(l.quantity) - qty(l.receivedQty))])));
  const [serials, setSerials] = useState<Record<string, string>>({});
  const receive = useMutation({
    mutationFn: () => api<{ number: string }>(`/purchase-orders/${row.id}/receive`, {
      method: 'POST',
      body: {
        ...(warehouseId ? { warehouseId } : {}), receivedDate: date, ...(notes ? { notes } : {}),
        lines: lines.filter((l) => Number(q[l.id]) > 0).map((l) => {
          const s = (serials[l.id] ?? '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
          return { lineId: l.id, quantity: q[l.id], ...(s.length ? { serials: s } : {}) };
        }),
      },
    }),
    onSuccess: async (r) => { await refresh(); toast(`Goods receipt ${r.number} recorded`); onClose(); },
  });
  return (
    <Dialog open={open} onClose={onClose} className="max-w-3xl" title="Receive goods" description="Adds the stock to the warehouse and records serial numbers."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={receive.isPending} disabled={!lines.some((l) => Number(q[l.id]) > 0)} onClick={() => receive.mutate()}><PackageCheck className="size-4" /> Receive</Button></>}>
      <div className="space-y-4 px-5 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <WarehouseSelect value={warehouseId} onChange={setWarehouseId} />
          <Field label="Received on">{(p) => <Input {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        </div>
        {!lines.length ? <Notice tone="green">Everything on this order has been received.</Notice> : (
          <ul className="space-y-3">
            {lines.map((l) => {
              const open_ = qty(l.quantity) - qty(l.receivedQty);
              const tracked = stock.data?.get(l.productId!)?.trackSerial;
              return (
                <li key={l.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900">{l.product?.name ?? l.description}</p>
                      <p className="text-xs text-slate-500">Ordered {qty(l.quantity)} · received {qty(l.receivedQty)} · open {open_}{tracked && <> · <Badge tone="violet">Serial tracked</Badge></>}</p>
                    </div>
                    <Input aria-label={`Quantity for ${l.description}`} inputMode="decimal" className="h-8 w-24 text-right" value={q[l.id] ?? ''}
                      onChange={(e) => setQ((s) => ({ ...s, [l.id]: e.target.value.replace(/[^\d.]/g, '') }))} />
                  </div>
                  {tracked && Number(q[l.id]) > 0 && (
                    <div className="mt-3"><SerialInput count={Number(q[l.id])} value={serials[l.id] ?? ''} onChange={(v) => setSerials((s) => ({ ...s, [l.id]: v }))} /></div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <Field label="Notes">{(p) => <Input {...p} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        <ErrorAlert error={receive.error} />
      </div>
    </Dialog>
  );
}

// ───────────── Deliver goods (sales order) ─────────────

function SerialPicker({ productId, warehouseId, count, value, onChange }: { productId: string; warehouseId: string; count: number; value: string[]; onChange: (v: string[]) => void }) {
  const q = useQuery({
    queryKey: ['inventory', 'serials', productId, warehouseId],
    queryFn: ({ signal }) => api<{ id: string; serialNumber: string }[]>('/inventory/serials/available', { query: { productId, warehouseId: warehouseId || undefined }, signal }),
  });
  const [filter, setFilter] = useState('');
  if (q.isPending) return <Spinner />;
  const list = (q.data ?? []).filter((s) => s.serialNumber.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <Input aria-label="Find a serial number" className="h-8 max-w-56 text-xs" placeholder="Find serial…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className={cn('text-xs', value.length === count ? 'text-emerald-700' : 'text-slate-500')}>{value.length} of {count} picked</span>
      </div>
      {!q.data?.length ? <p className="text-xs text-amber-700">No serial numbers in stock here.</p> : (
        <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
          {list.map((s) => {
            const on = value.includes(s.serialNumber);
            return (
              <button key={s.id} type="button" aria-pressed={on}
                onClick={() => onChange(on ? value.filter((v) => v !== s.serialNumber) : value.length < count ? [...value, s.serialNumber] : value)}
                className={cn('cursor-pointer rounded-md border px-2 py-1 font-mono text-xs transition-colors',
                  on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300')}>
                {s.serialNumber}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DeliverDialog({ open, onClose, row }: { open: boolean; onClose: () => void; row: RecordRow }) {
  const toast = useToast();
  const refresh = useRefresh();
  const lines = ((row.lines as DocLineRow[] | undefined) ?? []).filter((l) => l.productId && !l.isService && qty(l.quantity) > qty(l.deliveredQty));
  const stock = useStock([...new Set(lines.map((l) => l.productId!))], open);
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(todayIst());
  const [q, setQ] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(qty(l.quantity) - qty(l.deliveredQty))])));
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const deliver = useMutation({
    mutationFn: () => api<{ number: string }>(`/sales-orders/${row.id}/deliver`, {
      method: 'POST',
      body: {
        ...(warehouseId ? { warehouseId } : {}), deliveryDate: date,
        lines: lines.filter((l) => Number(q[l.id]) > 0).map((l) => ({ lineId: l.id, quantity: q[l.id], ...(serials[l.id]?.length ? { serials: serials[l.id] } : {}) })),
      },
    }),
    onSuccess: async (r) => { await refresh(); toast(`Delivery challan ${r.number} created`); onClose(); },
  });
  return (
    <Dialog open={open} onClose={onClose} className="max-w-3xl" title="Deliver goods" description="Takes the stock out of the warehouse and creates a delivery challan."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={deliver.isPending} disabled={!lines.some((l) => Number(q[l.id]) > 0)} onClick={() => deliver.mutate()}><Truck className="size-4" /> Deliver</Button></>}>
      <div className="space-y-4 px-5 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <WarehouseSelect value={warehouseId} onChange={(v) => { setWarehouseId(v); setSerials({}); }} />
          <Field label="Delivery date">{(p) => <Input {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        </div>
        {!lines.length ? <Notice tone="green">All goods on this order have been delivered.</Notice> : (
          <ul className="space-y-3">
            {lines.map((l) => {
              const s = stock.data?.get(l.productId!);
              const available = s ? (warehouseId ? s.warehouses.find((w) => w.id === warehouseId)?.onHand ?? '0' : s.onHand) : null;
              return (
                <li key={l.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900">{l.product?.name ?? l.description}</p>
                      <p className="text-xs text-slate-500">
                        Ordered {qty(l.quantity)} · delivered {qty(l.deliveredQty)}
                        {available !== null && <> · <span className={Number(available) < Number(q[l.id] ?? 0) ? 'font-medium text-red-600' : ''}>{Number(available)} in stock</span></>}
                      </p>
                    </div>
                    <Input aria-label={`Quantity for ${l.description}`} inputMode="decimal" className="h-8 w-24 text-right" value={q[l.id] ?? ''}
                      onChange={(e) => setQ((x) => ({ ...x, [l.id]: e.target.value.replace(/[^\d.]/g, '') }))} />
                  </div>
                  {s?.trackSerial && Number(q[l.id]) > 0 && (
                    <div className="mt-3 border-t border-slate-100 pt-3">
                      <SerialPicker productId={l.productId!} warehouseId={warehouseId} count={Number(q[l.id])} value={serials[l.id] ?? []} onChange={(v) => setSerials((x) => ({ ...x, [l.id]: v }))} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <ErrorAlert error={deliver.error} />
      </div>
    </Dialog>
  );
}

// ───────────── Adjust stock (product) ─────────────

export function AdjustStockDialog({ open, onClose, productId, trackSerial }: { open: boolean; onClose: () => void; productId: string; trackSerial: boolean }) {
  const toast = useToast();
  const refresh = useRefresh();
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState('1');
  const [warehouseId, setWarehouseId] = useState('');
  const [reason, setReason] = useState('');
  const [serials, setSerials] = useState('');
  const adjust = useMutation({
    mutationFn: () => {
      const list = serials.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
      return api('/inventory/adjustments', {
        method: 'POST',
        body: { productId, quantity: `${direction === 'out' ? '-' : ''}${amount}`, reason, ...(warehouseId ? { warehouseId } : {}), ...(list.length ? { serials: list } : {}) },
      });
    },
    onSuccess: async () => { await refresh(); toast('Stock adjusted'); onClose(); },
  });
  return (
    <Dialog open={open} onClose={onClose} title="Adjust stock" description="For counts, damage or opening stock. Every change is kept in the stock ledger."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={adjust.isPending} disabled={!Number(amount) || !reason.trim()} onClick={() => adjust.mutate()}>Save adjustment</Button></>}>
      <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
        <Field label="Change">
          {(p) => (
            <Select {...p} value={direction} onChange={(e) => setDirection(e.target.value as 'in' | 'out')}>
              <option value="in">Add stock</option><option value="out">Remove stock</option>
            </Select>
          )}
        </Field>
        <Field label="Quantity">{(p) => <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />}</Field>
        <div className="sm:col-span-2"><WarehouseSelect value={warehouseId} onChange={setWarehouseId} /></div>
        <Field label="Reason" required className="sm:col-span-2">{(p) => <Input {...p} placeholder="Opening stock, cycle count, damaged…" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {trackSerial && (
          <div className="sm:col-span-2">
            <p className="mb-1.5 text-[13px] font-medium text-slate-700">Serial numbers</p>
            <SerialInput count={Number(amount) || 0} value={serials} onChange={setSerials} />
          </div>
        )}
        <ErrorAlert error={adjust.error} className="sm:col-span-2" />
      </div>
    </Dialog>
  );
}

// ───────────── Panels ─────────────

function DocumentsPanel({ title, icon, items, dateKey, empty }: { title: string; icon: ReactNode; items: Receipt[] | undefined; dateKey: 'receivedDate' | 'deliveryDate'; empty: string }) {
  if (!items) return null;
  return (
    <Card>
      <CardHeader title={title} icon={icon} description={items.length ? `${items.length} document${items.length === 1 ? '' : 's'}` : undefined} />
      {!items.length ? <p className="px-5 py-6 text-sm text-slate-500">{empty}</p> : (
        <ul className="divide-y divide-slate-100">
          {items.map((r) => (
            <li key={r.id} className="px-5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-sm font-medium text-slate-900">{r.number}</p>
                <p className="text-xs text-slate-500">{formatCalendarDate(r[dateKey])} · {r.warehouse.name}</p>
              </div>
              <ul className="mt-1.5 space-y-1">
                {r.lines.map((l) => (
                  <li key={l.id} className="text-xs text-slate-600">
                    {qty(l.quantity)} × {l.product?.name ?? 'Item'}
                    {l.serials.length > 0 && <span className="ml-2 font-mono text-slate-500">{l.serials.slice(0, 6).join(', ')}{l.serials.length > 6 ? ` +${l.serials.length - 6}` : ''}</span>}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ScheduleRow({ p }: { p: { start: string; end: string; state: string; invoice: { id: string; number: string | null; status: string } | null } }) {
  return (
    <tr className={cn(p.state === 'Current' && 'bg-brand-50/50')}>
      <td className="px-5 py-2 text-slate-700">{formatCalendarDate(p.start)} – {formatCalendarDate(p.end)}</td>
      <td className="px-3 py-2"><Badge tone={p.state === 'Billed' ? 'green' : p.state === 'Current' ? 'brand' : 'slate'}>{p.state}</Badge></td>
      <td className="px-5 py-2 text-right">
        {p.invoice ? <Link to={`/invoices/${p.invoice.id}`} className="font-mono text-xs text-brand-700 hover:underline">{p.invoice.number ?? 'Draft invoice'}</Link> : <span className="text-xs text-slate-400">—</span>}
      </td>
    </tr>
  );
}

function SubscriptionPanels({ row }: { row: RecordRow }) {
  const schedule = (row.schedule as Parameters<typeof ScheduleRow>[0]['p'][] | undefined) ?? [];
  const changes = (row.changes as {
    id: string; kind: string; effectiveDate: string; qtyBefore: string; qtyChange: string; qtyAfter: string; amount: string | null;
    salesOrder: { id: string; number: string | null; orderType: string; status: string } | null;
  }[] | undefined) ?? [];
  const [all, setAll] = useState(false);
  const billed = schedule.filter((p) => p.state === 'Billed').length;
  const shown = all ? schedule : schedule.slice(Math.max(0, billed - 1), Math.max(0, billed - 1) + 6);
  return (
    <>
      <Card>
        <CardHeader title="Licence history" icon={<History />} description="Every change to the number of licences" />
        {!changes.length ? <p className="px-5 py-6 text-sm text-slate-500">No changes yet.</p> : (
          <ol className="relative space-y-4 px-5 py-4">
            {changes.map((c) => (
              <li key={c.id} className="flex gap-3">
                <span className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold', c.kind === 'NEW' ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-100 text-brand-700')}>
                  {c.kind === 'NEW' ? 'N' : '+'}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="text-slate-900">
                    {c.kind === 'NEW' ? `Started with ${qty(c.qtyAfter)}` : `Added ${qty(c.qtyChange)}: ${qty(c.qtyBefore)} → ${qty(c.qtyAfter)}`}
                    <span className="ml-2 text-xs text-slate-500">from {formatCalendarDate(c.effectiveDate)}</span>
                  </p>
                  {c.salesOrder && (
                    <Link to={`/sales-orders/${c.salesOrder.id}`} className="text-xs text-brand-700 hover:underline">
                      {c.salesOrder.orderType} order {c.salesOrder.number ?? ''}
                    </Link>
                  )}
                  {c.amount && Number(c.amount) > 0 && <span className="ml-2 text-xs text-slate-500">pro-rata {inr(c.amount)}</span>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>
      <Card>
        <CardHeader title="Billing schedule" icon={<CalendarClock />} description={`${billed} of ${schedule.length} periods billed`}
          actions={schedule.length > 6 ? <Button variant="ghost" size="xs" onClick={() => setAll((a) => !a)}>{all ? 'Show fewer' : 'Show all'}</Button> : undefined} />
        <table className="w-full text-sm">
          <tbody className="divide-y divide-slate-100">{shown.map((p) => <ScheduleRow key={p.start} p={p} />)}</tbody>
        </table>
      </Card>
    </>
  );
}

function ProductStockPanel({ row }: { row: RecordRow }) {
  const stock = useQuery({ queryKey: ['inventory', 'stock', row.id], queryFn: ({ signal }) => api<StockRow[]>('/inventory/stock', { query: { productId: row.id }, signal }) });
  const moves = useQuery({ queryKey: ['inventory', 'movements', row.id], queryFn: ({ signal }) => api<Movement[]>('/inventory/movements', { query: { productId: row.id, limit: 10 }, signal }) });
  const s = stock.data?.[0];
  return (
    <Card>
      <CardHeader title="Stock" icon={<Boxes />} description={s ? `${qty(s.onHand)} ${s.unit ?? 'units'} on hand${s.value ? ` · ${inr(s.value)}` : ''}` : undefined}
        actions={<Link to={`/inventory?product=${row.id}`} className="text-xs font-medium text-brand-600 hover:underline">Ledger</Link>} />
      {stock.isPending ? <Spinner className="m-5" /> : !s ? null : (
        <div className="grid gap-px bg-slate-100 sm:grid-cols-3">
          {s.warehouses.length ? s.warehouses.map((w) => (
            <div key={w.id} className="bg-white px-5 py-3">
              <p className="text-xs text-slate-500">{w.name}</p>
              <p className="text-lg font-semibold text-slate-900 tabular">{qty(w.onHand)}</p>
            </div>
          )) : <p className="bg-white px-5 py-4 text-sm text-slate-500 sm:col-span-3">No stock yet. Receive a purchase order or adjust the stock.</p>}
        </div>
      )}
      {!!moves.data?.length && (
        <table className="w-full border-t border-slate-100 text-sm">
          <tbody className="divide-y divide-slate-100">
            {moves.data.map((m) => (
              <tr key={m.id}>
                <td className="px-5 py-2 text-xs text-slate-500">{formatCalendarDate(m.movementDate)}</td>
                <td className="px-3 py-2 text-slate-700">{MOVE_LABEL[m.kind] ?? m.kind}{m.refNumber && <span className="ml-1.5 font-mono text-xs text-slate-500">{m.refNumber}</span>}</td>
                <td className={cn('px-3 py-2 text-right font-medium tabular', Number(m.quantity) < 0 ? 'text-red-600' : 'text-emerald-700')}>{Number(m.quantity) > 0 ? '+' : ''}{qty(m.quantity)}</td>
                <td className="px-5 py-2 text-right text-slate-500 tabular">{qty(m.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export const MOVE_LABEL: Record<string, string> = { RECEIPT: 'Received', DELIVERY: 'Delivered', ADJUSTMENT: 'Adjusted', TRANSFER_IN: 'Transfer in', TRANSFER_OUT: 'Transfer out', RETURN: 'Returned' };

// ───────────── Hook used by the record detail page ─────────────

/** Module-specific actions (buttons + their dialogs) and panels for a record's detail page. */
export function useRecordFeatures(meta: ModuleMeta, row: RecordRow): { actions: ReactNode; panels: ReactNode; banner?: ReactNode } {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefresh();
  const [dialog, setDialog] = useState<null | 'licences' | 'receive' | 'deliver' | 'adjust'>(null);
  const actionSet = useMemo(() => new Set(meta.features.actions ?? []), [meta.features.actions]);
  const m = meta.module;
  const lines = (row.lines as DocLineRow[] | undefined) ?? [];

  const orderSubs = useQuery({
    queryKey: ['feature', 'order-subscriptions', row.id],
    queryFn: ({ signal }) => api<Subscription[]>(`/sales-orders/${row.id}/subscriptions`, { signal }),
    enabled: m === 'SALES_ORDER',
  });
  const receipts = useQuery({
    queryKey: ['feature', 'receipts', row.id],
    queryFn: ({ signal }) => api<Receipt[]>(`/purchase-orders/${row.id}/receipts`, { signal }),
    enabled: m === 'PURCHASE_ORDER',
  });
  const deliveries = useQuery({
    queryKey: ['feature', 'deliveries', row.id],
    queryFn: ({ signal }) => api<Receipt[]>(`/sales-orders/${row.id}/deliveries`, { signal }),
    enabled: m === 'SALES_ORDER',
  });
  const createPo = useMutation({
    mutationFn: () => api<RecordRow>(`/sales-orders/${row.id}/purchase-order`, { method: 'POST', body: {} }),
    onSuccess: async (po) => { await refresh(); toast('Draft purchase order created'); navigate(`/purchase-orders/${po.id}`); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not create the purchase order', 'error'),
  });
  const billNext = useMutation({
    mutationFn: () => api<RecordRow>(`/subscriptions/${row.id}/bill-next`, { method: 'POST' }),
    onSuccess: async (inv) => { await refresh(); toast('Invoice for the next period created'); navigate(`/invoices/${inv.id}`); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not bill the period', 'error'),
  });

  const close = () => setDialog(null);
  const btns: ReactNode[] = [];
  const panels: ReactNode[] = [];
  let banner: ReactNode;

  if (m === 'SALES_ORDER') {
    const confirmed = row.status === 'Confirmed' || row.status === 'Delivered';
    const subs = orderSubs.data ?? [];
    if (actionSet.has('addLicences') && confirmed && subs.some((s) => s.status === 'Active') && can('SALES_ORDER', 'create')) {
      btns.push(<Button key="lic" onClick={() => setDialog('licences')}><Repeat className="size-4" /> Add licences</Button>);
    }
    const undelivered = lines.some((l) => l.productId && !l.isService && qty(l.quantity) > qty(l.deliveredQty));
    if (actionSet.has('deliver') && row.status === 'Confirmed' && undelivered && can('INVENTORY', 'create')) {
      btns.push(<Button key="del" variant="outline" onClick={() => setDialog('deliver')}><Truck className="size-4" /> Deliver</Button>);
    }
    if (actionSet.has('createPurchaseOrder') && can('PURCHASE_ORDER', 'create') && lines.some((l) => l.productId)) {
      btns.push(<Button key="po" variant="outline" loading={createPo.isPending} onClick={() => createPo.mutate()}><ShoppingCart className="size-4" /> Purchase order</Button>);
    }
    if (row.orderType === 'Add-on' && row.parentOrderId) {
      banner = (
        <Notice tone="brand" icon={<Repeat />} title="Licence add-on order">
          Billed pro-rata to the end of the current period, co-terminous with the{' '}
          <Link to={`/sales-orders/${String(row.parentOrderId)}`} className="font-medium underline">original order</Link>.
        </Notice>
      );
    }
    if (subs.length) {
      panels.push(
        <Card key="subs">
          <CardHeader title="Licences from this order" icon={<Repeat />} description={`${subs.length} subscription${subs.length === 1 ? '' : 's'}`} />
          <ul className="divide-y divide-slate-100">
            {subs.map((s) => (
              <li key={s.id}>
                <Link to={`/subscriptions/${s.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{s.name}</p>
                    <p className="text-xs text-slate-500">{qty(s.quantity)} × {inr(s.unitPrice)} · {s.billingFrequency} · ends {formatCalendarDate(s.termEnd)}</p>
                  </div>
                  <Badge tone={s.status === 'Active' ? 'green' : 'slate'}>{s.status}</Badge>
                  <ArrowRight className="size-4 text-slate-300" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>,
      );
    }
    if (deliveries.data?.length) panels.push(<DocumentsPanel key="dc" title="Deliveries" icon={<Truck />} items={deliveries.data} dateKey="deliveryDate" empty="" />);
    if (dialog === 'licences') panels.push(<AddLicencesDialog key="d-lic" open onClose={close} subscriptions={subs} salesOrderId={row.id} />);
    if (dialog === 'deliver') panels.push(<DeliverDialog key="d-del" open onClose={close} row={row} />);
  }

  if (m === 'PURCHASE_ORDER') {
    const openLines = lines.some((l) => l.productId && !l.isService && qty(l.quantity) > qty(l.receivedQty));
    if (actionSet.has('receive') && openLines && !['Cancelled', 'Received'].includes(String(row.status)) && can('INVENTORY', 'create')) {
      btns.push(<Button key="rcv" onClick={() => setDialog('receive')}><PackageCheck className="size-4" /> Receive goods</Button>);
    }
    panels.push(<DocumentsPanel key="grn" title="Goods receipts" icon={<PackageCheck />} items={receipts.data} dateKey="receivedDate" empty="Nothing received yet." />);
    if (dialog === 'receive') panels.push(<ReceiveDialog key="d-rcv" open onClose={close} row={row} />);
  }

  if (m === 'SUBSCRIPTION') {
    if (row.status === 'Active' && actionSet.has('addLicences') && can('SALES_ORDER', 'create')) {
      btns.push(<Button key="lic" onClick={() => setDialog('licences')}><Repeat className="size-4" /> Add licences</Button>);
    }
    if (row.status === 'Active' && actionSet.has('billNext') && row.nextBillingDate && can('INVOICE', 'create')) {
      btns.push(<Button key="bill" variant="outline" loading={billNext.isPending} onClick={() => billNext.mutate()}><Receipt className="size-4" /> Bill next period</Button>);
    }
    panels.push(<SubscriptionPanels key="sub" row={row} />);
    if (dialog === 'licences') panels.push(<AddLicencesDialog key="d-lic" open onClose={close} subscriptions={[row as unknown as Subscription]} />);
  }

  if (m === 'PRODUCT' && row.trackInventory) {
    if (actionSet.has('adjustStock') && can('INVENTORY', 'create')) {
      btns.push(<Button key="adj" variant="outline" onClick={() => setDialog('adjust')}><SlidersHorizontal className="size-4" /> Adjust stock</Button>);
    }
    if (can('INVENTORY', 'view')) panels.push(<ProductStockPanel key="stock" row={row} />);
    if (dialog === 'adjust') panels.push(<AdjustStockDialog key="d-adj" open onClose={close} productId={row.id} trackSerial={!!row.trackSerial} />);
  }

  if (m === 'ASSET') {
    banner = <Notice tone="slate" icon={<FileClock />}>Serial numbers enter stock on a goods receipt and leave on a delivery; their history is in the timeline below.</Notice>;
  }

  return { actions: btns.length ? <>{btns}</> : null, panels: panels.length ? <>{panels}</> : null, banner };
}
