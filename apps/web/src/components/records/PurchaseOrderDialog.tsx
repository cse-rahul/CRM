import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ShoppingCart } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Badge, Button, Checkbox, Dialog, ErrorAlert, Field, Input, Notice, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { inr, STATE_OPTIONS } from '@/lib/format';
import { LookupInput } from './LookupInput';

interface VendorPrice { vendorId: string; vendorName: string; unitPrice: string; poNumber: string | null; poDate: string }
export interface PlanLine {
  lineId: string; productId: string | null; product: string | null; description: string; unit: string | null; isService: boolean;
  quantity: string; ordered: string; remaining: string; salePrice: string;
  vendor: { id: string; name: string; source: 'PREFERRED' | 'LAST_PURCHASE' } | null;
  vendorPrices: VendorPrice[]; purchasePrice: string | null;
}
interface Plan { salesOrder: { id: string; number: string | null; subject: string }; lines: PlanLine[] }
interface Pick { selected: boolean; quantity: string; vendorId: string | null; vendorName: string; unitPrice: string; priceNote: string | null }

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

/** The price to buy at from a vendor: the last price paid to that vendor, else the product's purchase price. */
function priceFor(l: PlanLine, vendorId: string | null): { unitPrice: string; priceNote: string | null } {
  const last = vendorId ? l.vendorPrices.find((p) => p.vendorId === vendorId) : undefined;
  if (last) return { unitPrice: last.unitPrice, priceNote: `Last bought at this price${last.poNumber ? ` on ${last.poNumber}` : ''}` };
  if (l.purchasePrice) return { unitPrice: l.purchasePrice, priceNote: 'Product purchase price' };
  return { unitPrice: '', priceNote: null };
}

export function initialPicks(lines: PlanLine[]): Record<string, Pick> {
  return Object.fromEntries(lines.map((l) => {
    const vendorId = l.vendor?.id ?? null;
    return [l.lineId, {
      selected: Number(l.remaining) > 0 && !!l.productId,
      quantity: l.remaining,
      vendorId,
      vendorName: l.vendor?.name ?? '',
      ...priceFor(l, vendorId),
    }];
  }));
}

/** Errors per line and the orders to send, one per vendor in the order vendors first appear. */
export function buildOrders(lines: PlanLine[], picks: Record<string, Pick>) {
  const errors: Record<string, string> = {};
  const byVendor = new Map<string, { vendorId: string; vendorName: string; lines: { lineId: string; quantity: string; unitPrice: string }[]; total: number; margin: number }>();
  for (const l of lines) {
    const p = picks[l.lineId];
    if (!p?.selected) continue;
    const q = num(p.quantity);
    if (!(q > 0)) errors[l.lineId] = 'Enter a quantity';
    else if (q > Number(l.remaining)) errors[l.lineId] = `Only ${l.remaining} left to buy`;
    else if (!p.vendorId) errors[l.lineId] = 'Choose a vendor';
    else if (!AMOUNT.test(p.unitPrice)) errors[l.lineId] = 'Enter the purchase price';
    if (errors[l.lineId]) continue;
    const g = byVendor.get(p.vendorId!) ?? { vendorId: p.vendorId!, vendorName: p.vendorName, lines: [], total: 0, margin: 0 };
    g.lines.push({ lineId: l.lineId, quantity: p.quantity, unitPrice: p.unitPrice });
    g.total += q * Number(p.unitPrice);
    g.margin += q * (Number(l.salePrice) - Number(p.unitPrice));
    byVendor.set(p.vendorId!, g);
  }
  return { errors, orders: [...byVendor.values()] };
}

function NewVendor({ onCreated, onCancel }: { onCreated: (v: { id: string; name: string }) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [state, setState] = useState('');
  const create = useMutation({
    mutationFn: () => api<{ id: string; name: string }>('/vendors', {
      method: 'POST', body: { name: name.trim(), ...(gstin ? { gstin } : {}), ...(state ? { billingStateCode: state } : {}) },
    }),
    onSuccess: onCreated,
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  return (
    <div className="space-y-2 rounded-lg border border-brand-200 bg-brand-50/40 p-3">
      <p className="text-xs font-medium text-slate-700">New vendor</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="Vendor name" required error={fe.name}>{(p) => <Input {...p} className="h-8 text-xs" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="GSTIN" error={fe.gstin}>{(p) => <Input {...p} className="h-8 font-mono text-xs uppercase" maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase().trim())} />}</Field>
        <Field label="State" error={fe.billingStateCode} hint="Decides CGST+SGST or IGST">
          {(p) => (
            <Select {...p} className="h-8 text-xs" value={state} onChange={(e) => setState(e.target.value)}>
              <option value="">Choose…</option>
              {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </Select>
          )}
        </Field>
      </div>
      {!Object.keys(fe).length && <ErrorAlert error={create.error} />}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>Add vendor</Button>
      </div>
    </div>
  );
}

/**
 * Buy what a sales order needs: lines left to buy, the vendor and price for each (suggested from the preferred
 * vendor and past purchases), and one draft purchase order per vendor.
 */
export function PurchaseOrderDialog({ open, onClose, salesOrderId }: { open: boolean; onClose: () => void; salesOrderId: string }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const plan = useQuery({
    queryKey: ['feature', 'purchase-plan', salesOrderId],
    queryFn: ({ signal }) => api<Plan>(`/sales-orders/${salesOrderId}/purchase-plan`, { signal }),
    enabled: open, staleTime: 0,
  });
  const lines = useMemo(() => plan.data?.lines ?? [], [plan.data]);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [made, setMade] = useState<{ id: string; number: string | null; vendorId: string }[] | null>(null);
  useEffect(() => { if (plan.data) setPicks(initialPicks(plan.data.lines)); }, [plan.data]);

  const set = (lineId: string, patch: Partial<Pick>) => setPicks((s) => ({ ...s, [lineId]: { ...s[lineId]!, ...patch } }));
  const chooseVendor = (l: PlanLine, v: { id: string; name: string } | null) => set(l.lineId, { vendorId: v?.id ?? null, vendorName: v?.name ?? '', ...priceFor(l, v?.id ?? null) });
  const { errors, orders } = buildOrders(lines, picks);
  const selected = lines.filter((l) => picks[l.lineId]?.selected);

  const create = useMutation({
    mutationFn: () => api<{ id: string; number: string | null; vendorId: string }[]>(`/sales-orders/${salesOrderId}/purchase-orders`, {
      method: 'POST',
      body: { orders: orders.map((o) => ({ vendorId: o.vendorId, lines: o.lines })) },
    }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      await queryClient.invalidateQueries({ queryKey: ['feature'] });
      toast(r.length === 1 ? 'Draft purchase order created' : `${r.length} draft purchase orders created`);
      setMade(r);
    },
  });
  const submit = () => {
    setTried(true);
    if (!Object.keys(errors).length && orders.length) create.mutate();
  };
  const vendorName = (id: string) => orders.find((o) => o.vendorId === id)?.vendorName ?? 'Vendor';

  return (
    <Dialog open={open} onClose={onClose} className="max-w-4xl" title="Create purchase order"
      description="Pick the lines to buy, the vendor and the price. Lines for different vendors make one purchase order each."
      footer={made ? <Button onClick={onClose}>Done</Button> : (
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={create.isPending} disabled={!selected.length} onClick={submit}>
            <ShoppingCart className="size-4" /> {orders.length > 1 ? `Create ${orders.length} purchase orders` : 'Create purchase order'}
          </Button>
        </>
      )}>
      <div className="space-y-4 px-5 py-4">
        {plan.isPending ? <Spinner /> : plan.error ? <ErrorAlert error={plan.error} /> : made ? (
          <Notice tone="green" title="Purchase orders created">
            <ul className="mt-1 space-y-1">
              {made.map((m) => (
                <li key={m.id}><Link to={`/purchase-orders/${m.id}`} className="font-medium underline" onClick={onClose}>{m.number ?? 'Draft purchase order'}</Link> · {vendorName(m.vendorId)}</li>
              ))}
            </ul>
          </Notice>
        ) : !lines.some((l) => Number(l.remaining) > 0) ? (
          <Notice tone="green">Everything on this order is already on purchase orders.</Notice>
        ) : (
          <>
            <ul className="space-y-3">
              {lines.map((l) => {
                const p = picks[l.lineId];
                if (!p) return null;
                const done = Number(l.remaining) <= 0;
                const err = tried ? errors[l.lineId] : undefined;
                const margin = p.selected && AMOUNT.test(p.unitPrice) ? Number(l.salePrice) - Number(p.unitPrice) : null;
                return (
                  <li key={l.lineId} className={`rounded-xl border p-3 ${err ? 'border-red-300' : 'border-slate-200'} ${done ? 'opacity-60' : ''}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <Checkbox label={l.product ?? l.description} checked={p.selected} disabled={done}
                        onChange={(e) => set(l.lineId, { selected: e.target.checked })} />
                      <p className="text-xs text-slate-500">
                        Ordered by customer {l.quantity} · on purchase orders {l.ordered} · <strong>left {l.remaining}</strong> · sold at {inr(l.salePrice)}
                      </p>
                    </div>
                    {p.selected && !done && (
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem_9rem]">
                        <div className="space-y-1">
                          <span className="block text-[13px] font-medium text-slate-700">Vendor</span>
                          <LookupInput target="VENDOR" path="vendors" value={p.vendorId} text={p.vendorName} placeholder="Find vendor"
                            invalid={!!err && !p.vendorId}
                            onChange={(id, o) => chooseVendor(l, id ? { id, name: o?.text ?? '' } : null)} />
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            {l.vendor && p.vendorId === l.vendor.id && <Badge tone="slate">{l.vendor.source === 'PREFERRED' ? 'Preferred vendor' : 'Bought from last time'}</Badge>}
                            {l.vendorPrices.filter((v) => v.vendorId !== p.vendorId).slice(0, 3).map((v) => (
                              <button key={v.vendorId} type="button" className="cursor-pointer text-brand-700 hover:underline" onClick={() => chooseVendor(l, { id: v.vendorId, name: v.vendorName })}>
                                {v.vendorName} {inr(v.unitPrice)}
                              </button>
                            ))}
                            <button type="button" className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-brand-700 hover:underline" onClick={() => setAdding(l.lineId)}>
                              <Plus className="size-3" aria-hidden /> New vendor
                            </button>
                          </div>
                        </div>
                        <Field label="Quantity">
                          {(f) => <Input {...f} inputMode="decimal" className="text-right" value={p.quantity} onChange={(e) => set(l.lineId, { quantity: e.target.value.replace(/[^\d.]/g, '') })} />}
                        </Field>
                        <Field label="Purchase price" hint={p.priceNote ?? undefined}>
                          {(f) => <Input {...f} inputMode="decimal" className="text-right" value={p.unitPrice} onChange={(e) => set(l.lineId, { unitPrice: e.target.value.replace(/[^\d.]/g, ''), priceNote: null })} />}
                        </Field>
                      </div>
                    )}
                    {adding === l.lineId && (
                      <div className="mt-3">
                        <NewVendor onCancel={() => setAdding(null)} onCreated={(v) => {
                          setAdding(null);
                          // A new vendor goes on every chosen line that has none yet, and this one.
                          for (const x of lines) if (x.lineId === l.lineId || (picks[x.lineId]?.selected && !picks[x.lineId]?.vendorId)) chooseVendor(x, v);
                        }} />
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      {err ? <p role="alert" className="text-xs text-red-600">{err}</p> : <span />}
                      {margin !== null && (
                        <p className={`text-xs ${margin < 0 ? 'font-medium text-red-600' : 'text-slate-500'}`}>Margin {inr(margin.toFixed(2))} a unit</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {orders.length > 0 && (
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="mb-1 text-xs font-medium text-slate-700">{orders.length === 1 ? 'Purchase order' : `${orders.length} purchase orders`} (before GST)</p>
                <ul className="space-y-0.5 text-sm">
                  {orders.map((o) => (
                    <li key={o.vendorId} className="flex justify-between gap-3">
                      <span>{o.vendorName || 'Vendor'} · {o.lines.length} {o.lines.length === 1 ? 'line' : 'lines'}</span>
                      <span className="tabular-nums">{inr(o.total.toFixed(2))} <span className="text-xs text-slate-500">margin {inr(o.margin.toFixed(2))}</span></span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {tried && Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-red-700">Fix the highlighted lines to continue.</p>}
            <ErrorAlert error={create.error} />
          </>
        )}
      </div>
    </Dialog>
  );
}
