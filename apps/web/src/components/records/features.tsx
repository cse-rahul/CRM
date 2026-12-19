import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Boxes, FileClock, Hash, PackageCheck, Plus, Repeat, ShoppingCart, SlidersHorizontal, Truck,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import {
  Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Notice, Select, Spinner,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate, inr, unitName } from '@/lib/format';
import type { ModuleMeta, RecordRow } from '@/lib/types';
import { periodWord } from '@/lib/billing';
import { cn } from '@/lib/utils';
import { PriceBookPanel } from './PriceBook';
import { SerialEntry, serialsReady } from './SerialEntry';
import { ConfirmPaymentButton, QuoteVersionsPanel, useDealSubscriptionFeatures } from './subscriptions';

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
interface LicenceAddOn { lineId: string; quantity: string; serviceStart: string | null; serviceEnd: string | null; amount: string; order: { id: string; number: string | null; status: string } }
interface LicencePosition {
  lineId: string; description: string; unit: string | null; product: { id: string; name: string; billingFrequency: string | null } | null;
  billingFrequency: string | null; quantity: string; added: string; pending: string; current: string; unitPrice: string;
  serviceStart: string | null; serviceEnd: string | null; termEnd: string | null; addOns: LicenceAddOn[];
}
interface OrderLicences { order: { id: string; number: string | null; status: string; accountId: string }; lines: LicencePosition[] }
interface PreviewItem {
  lineId: string; description: string; product: string; currentQuantity: string; addQuantity: string; newQuantity: string; unitPrice: string;
  billingFrequency: string; termEnd: string; periodStart: string; periodEnd: string; serviceStart: string; days: number; periodDays: number;
  factor: string; amount: string; perUnit: string;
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

export function WarehouseSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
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

const lineName = (l: LicencePosition) => l.product?.name ?? l.description;

export function useOrderLicences(orderId: string, enabled = true) {
  return useQuery({
    queryKey: ['feature', 'order-licences', orderId],
    queryFn: ({ signal }) => api<OrderLicences>(`/sales-orders/${orderId}/licences`, { signal }),
    enabled,
  });
}

/** Add licences to lines of a confirmed order: a new add-on order, same price, same end date, billed pro-rata. */
export function AddLicencesDialog({ open, onClose, orderId, positions }: {
  open: boolean; onClose: () => void; orderId: string; positions: LicencePosition[];
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefresh();
  const today = todayIst();
  const live = positions.filter((p) => !p.termEnd || p.termEnd >= today);
  const [effectiveDate, setEffectiveDate] = useState(today);
  const [quantities, setQuantities] = useState<Record<string, string>>(() => (live.length === 1 ? { [live[0]!.lineId]: '1' } : {}));
  const [customerPo, setCustomerPo] = useState('');
  const [confirm, setConfirm] = useState(true);
  const items = Object.entries(quantities).filter(([, q]) => Number(q) > 0).map(([lineId, quantity]) => ({ lineId, quantity }));
  const key = JSON.stringify({ orderId, items, effectiveDate });
  const preview = useQuery({
    queryKey: ['feature', 'add-on-preview', key],
    queryFn: ({ signal }) => api<{ effectiveDate: string; items: PreviewItem[] }>(`/sales-orders/${orderId}/add-on/preview`, { method: 'POST', body: { items, effectiveDate }, signal }),
    enabled: open && items.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => api<RecordRow>(`/sales-orders/${orderId}/add-on`, {
      method: 'POST',
      body: { items, effectiveDate, ...(customerPo ? { customerPoNumber: customerPo } : {}), confirm },
    }),
    onSuccess: async (order) => {
      await refresh();
      toast(confirm ? 'Add-on order confirmed' : 'Draft add-on order created');
      onClose();
      navigate(`/sales-orders/${order.id}`);
    },
  });
  const total = (preview.data?.items ?? []).reduce((a, i) => a + Number(i.amount), 0);

  return (
    <Dialog open={open} onClose={onClose} className="max-w-3xl" title="Add licences"
      description="Creates an add-on sales order at the same price and the same end date, so renewals stay on one cycle. Billed pro rata to the end of the current billing period: price × days left ÷ days in the period, rounded per licence."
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
        {!live.length ? <Notice tone="amber">This order has no recurring lines that are still running.</Notice> : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Start date" hint="Licences are added from this day">{(p) => <Input {...p} type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />}</Field>
              <Field label="Customer PO number">{(p) => <Input {...p} value={customerPo} onChange={(e) => setCustomerPo(e.target.value)} />}</Field>
              <div className="flex items-end pb-2"><Checkbox label="Confirm the order now" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /></div>
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Product</th>
                    <th className="px-3 py-2 text-right font-medium">Current</th>
                    <th className="px-3 py-2 text-right font-medium">Add</th>
                    <th className="px-3 py-2 text-left font-medium">Ends</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {live.map((s) => (
                    <tr key={s.lineId}>
                      <td className="px-3 py-2">
                        <p className="font-medium text-slate-900">{lineName(s)}</p>
                        <p className="text-xs text-slate-500">{inr(s.unitPrice)} a {periodWord(s.billingFrequency)} · {String(s.billingFrequency).toLowerCase()} term</p>
                      </td>
                      <td className="px-3 py-2 text-right tabular">
                        {qty(s.current)}
                        {qty(s.pending) > 0 && <span className="block text-[11px] text-amber-700">+{qty(s.pending)} in draft</span>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input aria-label={`Licences to add to ${lineName(s)}`} inputMode="decimal" className="ml-auto h-8 w-24 text-right"
                          value={quantities[s.lineId] ?? ''} placeholder="0"
                          onChange={(e) => setQuantities((q) => ({ ...q, [s.lineId]: e.target.value.replace(/[^\d.]/g, '') }))} />
                      </td>
                      <td className="px-3 py-2 text-slate-600">{s.termEnd ? formatCalendarDate(s.termEnd) : '—'}</td>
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
                    <li key={i.lineId} className="flex flex-wrap items-start justify-between gap-3 text-sm">
                      <div>
                        <p className="font-medium text-slate-900">{i.product}: {qty(i.currentQuantity)} → {qty(i.newQuantity)}</p>
                        <p className="text-xs text-slate-600">
                          {qty(i.addQuantity)} × {inr(i.perUnit)} ({inr(i.unitPrice)} × {i.days}/{i.periodDays} days), {formatCalendarDate(i.serviceStart)} to {formatCalendarDate(i.periodEnd)}
                        </p>
                        {i.periodEnd < i.termEnd && <p className="text-xs text-slate-500">Later periods bill the new total, until {formatCalendarDate(i.termEnd)}</p>}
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

export function ReceiveDialog({ open, onClose, row }: { open: boolean; onClose: () => void; row: RecordRow }) {
  const toast = useToast();
  const refresh = useRefresh();
  const lines = ((row.lines as DocLineRow[] | undefined) ?? []).filter((l) => l.productId && !l.isService && qty(l.quantity) > qty(l.receivedQty));
  const stock = useStock([...new Set(lines.map((l) => l.productId!))], open);
  const [warehouseId, setWarehouseId] = useState(String(row.warehouseId ?? ''));
  const [date, setDate] = useState(todayIst());
  const [notes, setNotes] = useState('');
  const [q, setQ] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(qty(l.quantity) - qty(l.receivedQty))])));
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const receive = useMutation({
    mutationFn: () => api<{ number: string }>(`/purchase-orders/${row.id}/receive`, {
      method: 'POST',
      body: {
        ...(warehouseId ? { warehouseId } : {}), receivedDate: date, ...(notes ? { notes } : {}),
        lines: lines.filter((l) => Number(q[l.id]) > 0).map((l) => {
          const s = serials[l.id] ?? [];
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
                    <div className="mt-3 border-t border-slate-100 pt-3">
                      <SerialEntry mode="new" productId={l.productId!} count={Number(q[l.id])} value={serials[l.id] ?? []}
                        onChange={(v) => setSerials((s) => ({ ...s, [l.id]: v }))}
                        onUseCount={(n) => setQ((s) => ({ ...s, [l.id]: String(Math.min(n, open_)) }))} />
                    </div>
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
                      <SerialEntry mode="pick" productId={l.productId!} warehouseId={warehouseId} salesOrderId={row.id} count={Number(q[l.id])} value={serials[l.id] ?? []}
                        exclude={lines.filter((o) => o.id !== l.id && o.productId === l.productId).flatMap((o) => serials[o.id] ?? [])}
                        onChange={(v) => setSerials((x) => ({ ...x, [l.id]: v }))}
                        onUseCount={(n) => setQ((x) => ({ ...x, [l.id]: String(Math.min(n, qty(l.quantity) - qty(l.deliveredQty))) }))} />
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
  const [serials, setSerials] = useState<string[]>([]);
  const adjust = useMutation({
    mutationFn: () => {
      const list = serials;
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
      <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-2">
        <Field label="Change">
          {(p) => (
            <Select {...p} value={direction} onChange={(e) => { setDirection(e.target.value as 'in' | 'out'); setSerials([]); }}>
              <option value="in">Add stock</option><option value="out">Remove stock</option>
            </Select>
          )}
        </Field>
        <Field label="Quantity">{(p) => <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />}</Field>
        <div className="sm:col-span-2"><WarehouseSelect value={warehouseId} onChange={(v) => { setWarehouseId(v); if (direction === 'out') setSerials([]); }} /></div>
        <Field label="Reason" required className="sm:col-span-2">{(p) => <Input {...p} placeholder="Opening stock, cycle count, damaged…" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {trackSerial && (
          <div className="sm:col-span-2">
            <SerialEntry mode={direction === 'in' ? 'new' : 'pick'} productId={productId} warehouseId={warehouseId} count={Number(amount) || 0}
              value={serials} onChange={setSerials} onUseCount={(n) => setAmount(String(n))} />
          </div>
        )}
        <ErrorAlert error={adjust.error} className="sm:col-span-2" />
      </div>
    </Dialog>
  );
}

// ───────────── Stock out on an invoice ─────────────

export interface InvoiceStock {
  /** When the organisation takes goods out of stock: on a delivery challan, or when the invoice is issued. */
  mode: 'DELIVERY' | 'INVOICE';
  salesOrderId: string | null;
  warehouse: { id: string; name: string } | null;
  /** Goods the issue will take out of stock (only for a Draft invoice in INVOICE mode). */
  toShip: { lineId: string; productId: string; product: string; description: string; quantity: string; trackSerial: boolean }[];
  serials: {
    lineId: string; product: string; quantity: string;
    sources: { kind: 'INVOICE' | 'DELIVERY'; number: string | null; date: string | null; serials: string[] }[];
  }[];
}

export interface ShipInput { warehouseId: string; serials: Record<string, string[]> }

export function useInvoiceStock(invoiceId: string, enabled = true) {
  return useQuery({
    queryKey: ['feature', 'invoice-stock', invoiceId],
    queryFn: ({ signal }) => api<InvoiceStock>(`/invoices/${invoiceId}/stock`, { signal }),
    enabled,
  });
}

/** Every serial-tracked line has exactly its quantity of serials picked. */
export const shipReady = (stock: InvoiceStock | undefined, v: ShipInput) =>
  !stock || stock.toShip.every((l) => !l.trackSerial || serialsReady(v.serials[l.lineId] ?? [], qty(l.quantity)));

/** The warehouse and serials part of the issue request. */
export function shipBody(stock: InvoiceStock | undefined, v: ShipInput) {
  if (!stock?.toShip.length) return {};
  return {
    ...(v.warehouseId ? { warehouseId: v.warehouseId } : {}),
    lines: stock.toShip.map((l) => ({ lineId: l.lineId, ...(v.serials[l.lineId]?.length ? { serials: v.serials[l.lineId] } : {}) })),
  };
}

/** Warehouse and serial numbers for the goods an invoice takes out of stock when it is issued. */
export function InvoiceShipFields({ stock, value, onChange }: { stock: InvoiceStock; value: ShipInput; onChange: (v: ShipInput) => void }) {
  if (!stock.toShip.length) return null;
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 p-3">
      <div>
        <p className="text-sm font-medium text-slate-900">Stock out</p>
        <p className="text-xs text-slate-500">Issuing this invoice takes these goods out of stock.</p>
      </div>
      <WarehouseSelect value={value.warehouseId} onChange={(w) => onChange({ warehouseId: w, serials: {} })} />
      <ul className="space-y-3">
        {stock.toShip.map((l) => (
          <li key={l.lineId} className="border-t border-slate-100 pt-3">
            <p className="text-sm text-slate-800">{qty(l.quantity)} × {l.product}</p>
            {l.trackSerial && (
              <div className="mt-2">
                <SerialEntry mode="pick" productId={l.productId} warehouseId={value.warehouseId} salesOrderId={stock.salesOrderId ?? undefined}
                  count={qty(l.quantity)} value={value.serials[l.lineId] ?? []}
                  exclude={stock.toShip.filter((o) => o.lineId !== l.lineId && o.productId === l.productId).flatMap((o) => value.serials[o.lineId] ?? [])}
                  onChange={(v) => onChange({ ...value, serials: { ...value.serials, [l.lineId]: v } })} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Serial numbers that went to the customer against an invoice: from its own stock out, or from the order's delivery challans. */
function InvoiceSerialsPanel({ stock, status }: { stock: InvoiceStock; status: string }) {
  const pending = stock.mode === 'INVOICE' && status === 'Draft' ? 'Picked when the invoice is issued.' : 'Not delivered yet.';
  return (
    <Card>
      <CardHeader title="Serial numbers" icon={<Hash />}
        description={stock.warehouse ? `Taken out of ${stock.warehouse.name} when the invoice was issued` : stock.mode === 'INVOICE' ? 'Stock goes out when the invoice is issued' : 'From the delivery challans of the sales order'} />
      <ul className="divide-y divide-slate-100">
        {stock.serials.map((l) => (
          <li key={l.lineId} className="px-5 py-3">
            <p className="text-sm font-medium text-slate-900">{qty(l.quantity)} × {l.product}</p>
            {!l.sources.length ? <p className="mt-1 text-xs text-slate-500">{pending}</p> : (
              <ul className="mt-1.5 space-y-1.5">
                {l.sources.map((src, i) => (
                  <li key={i} className="text-xs text-slate-600">
                    <span className="text-slate-500">{src.kind === 'INVOICE' ? 'This invoice' : 'Delivery challan'}{src.number ? ` ${src.number}` : ''}{src.date ? ` · ${formatCalendarDate(src.date)}` : ''}</span>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {src.serials.map((n) => <span key={n} className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700">{n}</span>)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Card>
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

function OrderLicencesPanel({ data, isRoot }: { data: OrderLicences; isRoot: boolean }) {
  return (
    <Card>
      <CardHeader title="Licences" icon={<Repeat />}
        description={isRoot ? 'Recurring lines on this order and the licences added since' : `From order ${data.order.number ?? ''}`}
        actions={!isRoot ? <Link to={`/sales-orders/${data.order.id}`} className="text-xs font-medium text-brand-600 hover:underline">Original order</Link> : undefined} />
      <ul className="divide-y divide-slate-100">
        {data.lines.map((l) => (
          <li key={l.lineId} className="px-5 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium text-slate-900">{lineName(l)}</p>
              <p className="text-sm text-slate-900 tabular"><span className="font-semibold">{qty(l.current)}</span> <span className="text-xs text-slate-500">{unitName(l.unit) || 'licences'}</span></p>
            </div>
            <p className="text-xs text-slate-500">
              {qty(l.quantity)} ordered{qty(l.added) > 0 && ` + ${qty(l.added)} added`}{qty(l.pending) > 0 && ` · ${qty(l.pending)} in draft`}
              {' · '}{inr(l.unitPrice)} {l.billingFrequency?.toLowerCase() ?? ''}{l.termEnd && ` · ends ${formatCalendarDate(l.termEnd)}`}
            </p>
            {!!l.addOns.length && (
              <ul className="mt-2 space-y-1 border-l-2 border-brand-100 pl-3">
                {l.addOns.map((a) => (
                  <li key={a.lineId} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-slate-700">+{qty(a.quantity)} from {a.serviceStart ? formatCalendarDate(a.serviceStart) : '—'}</span>
                    <Link to={`/sales-orders/${a.order.id}`} className="font-mono text-brand-700 hover:underline">{a.order.number ?? 'Draft order'}</Link>
                    <Badge tone={a.order.status === 'Draft' ? 'amber' : 'green'}>{a.order.status}</Badge>
                    <span className="ml-auto text-slate-500 tabular">{inr(a.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}


function ProductStockPanel({ row }: { row: RecordRow }) {
  const stock = useQuery({ queryKey: ['inventory', 'stock', row.id], queryFn: ({ signal }) => api<StockRow[]>('/inventory/stock', { query: { productId: row.id }, signal }) });
  const moves = useQuery({ queryKey: ['inventory', 'movements', row.id], queryFn: ({ signal }) => api<Movement[]>('/inventory/movements', { query: { productId: row.id, limit: 10 }, signal }) });
  const s = stock.data?.[0];
  return (
    <Card>
      <CardHeader title="Stock" icon={<Boxes />} description={s ? `${qty(s.onHand)} ${unitName(s.unit) || 'units'} on hand${s.value ? ` · ${inr(s.value)}` : ''}` : undefined}
        actions={<Link to={`/inventory?product=${row.id}`} className="text-xs font-medium text-brand-600 hover:underline">Ledger</Link>} />
      {stock.isPending ? <Spinner className="m-5" /> : !s ? null : (
        <div className="grid grid-cols-1 gap-px bg-slate-100 sm:grid-cols-3">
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

export const MOVE_LABEL: Record<string, string> = { RECEIPT: 'Received', DELIVERY: 'Delivered', INVOICE: 'Invoiced', ADJUSTMENT: 'Adjusted', TRANSFER_IN: 'Transfer in', TRANSFER_OUT: 'Transfer out', RETURN: 'Returned' };

// ───────────── Hook used by the record detail page ─────────────

/** Module-specific actions (buttons + their dialogs) and panels for a record's detail page. */
export function useRecordFeatures(meta: ModuleMeta, row: RecordRow): {
  actions: ReactNode; panels: ReactNode; banner?: ReactNode;
  /** Open one of the module's dialogs (the board opens a record this way to receive goods). */
  openDialog: (d: 'receive') => void;
} {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefresh();
  const [dialog, setDialog] = useState<null | 'licences' | 'receive' | 'deliver' | 'adjust'>(null);
  const actionSet = useMemo(() => new Set(meta.features.actions ?? []), [meta.features.actions]);
  const m = meta.module;
  const lines = (row.lines as DocLineRow[] | undefined) ?? [];

  const licences = useOrderLicences(row.id, m === 'SALES_ORDER' && row.status !== 'Cancelled');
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

  const invoiceStock = useInvoiceStock(row.id, m === 'INVOICE' && row.status !== 'Cancelled');
  const dealSubs = useDealSubscriptionFeatures(row, m === 'DEAL');

  const close = () => setDialog(null);
  const btns: ReactNode[] = [];
  const panels: ReactNode[] = [];
  let banner: ReactNode;

  if (m === 'DEAL') {
    btns.push(...dealSubs.buttons);
    panels.push(...dealSubs.panels);
    banner = dealSubs.banner;
  }

  if (m === 'QUOTE') {
    const change = (row.lines as { subscriptionAction?: string | null; snapshot?: { kind?: string } | null }[] | undefined)?.find((l) => l.subscriptionAction || l.snapshot);
    if (change) {
      banner = (
        <Notice tone="brand" icon={<Repeat />} title={change.subscriptionAction === 'RENEWAL' ? 'Subscription renewal' : change.subscriptionAction === 'ADD_SEATS' ? 'Users added to a subscription' : 'Co-terminous subscription'}>
          Prices on this quote were frozen when it was made, so later changes to the subscription never alter it. Licences reach the subscription when the invoice is issued.
        </Notice>
      );
    }
    panels.push(<QuoteVersionsPanel key="versions" quote={row} />);
  }

  if (m === 'INVOICE' && row.status === 'Issued' && can('INVOICE', 'edit')) {
    btns.push(<ConfirmPaymentButton key="pay" invoice={row} />);
  }
  if (m === 'INVOICE' && invoiceStock.data?.serials.length) {
    panels.push(<InvoiceSerialsPanel key="inv-serials" stock={invoiceStock.data} status={String(row.status)} />);
  }

  if (m === 'SALES_ORDER') {
    const confirmed = row.status === 'Confirmed' || row.status === 'Delivered';
    const lic = licences.data;
    const isRoot = !lic || lic.order.id === row.id;
    const rootConfirmed = lic ? ['Confirmed', 'Delivered'].includes(lic.order.status) : confirmed;
    if (actionSet.has('addLicences') && rootConfirmed && lic?.lines.length && can('SALES_ORDER', 'create')) {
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
    if (lic?.lines.length) panels.push(<OrderLicencesPanel key="lic" data={lic} isRoot={isRoot} />);
    if (deliveries.data?.length) panels.push(<DocumentsPanel key="dc" title="Deliveries" icon={<Truck />} items={deliveries.data} dateKey="deliveryDate" empty="" />);
    if (dialog === 'licences') panels.push(<AddLicencesDialog key="d-lic" open onClose={close} orderId={lic?.order.id ?? row.id} positions={lic?.lines ?? []} />);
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

  if (m === 'PRODUCT' && row.billingType === 'Recurring') panels.push(<PriceBookPanel key="price-book" product={row} />);

  if (m === 'PRODUCT' && row.trackInventory) {
    if (actionSet.has('adjustStock') && can('INVENTORY', 'create')) {
      btns.push(<Button key="adj" variant="outline" onClick={() => setDialog('adjust')}><SlidersHorizontal className="size-4" /> Adjust stock</Button>);
    }
    if (can('INVENTORY', 'view')) panels.push(<ProductStockPanel key="stock" row={row} />);
    if (dialog === 'adjust') panels.push(<AdjustStockDialog key="d-adj" open onClose={close} productId={row.id} trackSerial={!!row.trackSerial} />);
  }

  if (m === 'ASSET') {
    banner = <Notice tone="slate" icon={<FileClock />}>Serial numbers enter stock on a goods receipt and leave on a delivery or an invoice; their history is in the timeline below.</Notice>;
  }

  return { actions: btns.length ? <>{btns}</> : null, panels: panels.length ? <>{panels}</> : null, banner, openDialog: setDialog };
}
