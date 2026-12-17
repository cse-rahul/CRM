import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Boxes, CalendarClock, PackageOpen, Plus, Receipt, ScanBarcode, Search, ShoppingCart, SlidersHorizontal, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AdjustStockDialog, MOVE_LABEL, useWarehouses } from '@/components/records/features';
import { useToast } from '@/components/Toast';
import { Badge, Button, buttonVariants, Card, CardHeader, Checkbox, EmptyState, ErrorAlert, Field, Input, Notice, PageHeader, Select, Spinner, StatCard, Tabs } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate, inr, inrCompact } from '@/lib/format';
import { cn } from '@/lib/utils';

interface Summary {
  trackedProducts: number; unitsOnHand: string; stockValue: string; lowStock: number; outOfStock: number; serialsInStock: number;
  openPurchaseOrders: number; ordersToDeliver: number;
}
interface StockRow {
  productId: string; name: string; code: string | null; unit: string | null; trackSerial: boolean; onHand: string; reorderLevel: string | null;
  low: boolean; purchasePrice: string | null; value: string | null; warehouses: { id: string; name: string; onHand: string }[];
}
interface Movement {
  id: string; kind: string; quantity: string; balance: string; movementDate: string; reason: string | null; serials: string[];
  refType: string | null; refId: string | null; refNumber: string | null; product: { id: string; name: string }; warehouse: { id: string; name: string };
}
interface BillingResult { asOf: string; invoiced: number; results: { subscriptionId: string; invoiceId?: string; error?: string }[] }

type Tab = 'stock' | 'ledger' | 'billing';

function StockTab({ low, setLow }: { low: boolean; setLow: (v: boolean) => void }) {
  const [q, setQ] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [adjust, setAdjust] = useState<StockRow | null>(null);
  const { can } = useAuth();
  const warehouses = useWarehouses();
  const stock = useQuery({
    queryKey: ['inventory', 'stock', { q, warehouseId, low }],
    queryFn: ({ signal }) => api<StockRow[]>('/inventory/stock', { query: { q: q || undefined, warehouseId: warehouseId || undefined, low: low ? 'true' : undefined }, signal }),
  });
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
          <Input aria-label="Search products" placeholder="Search products" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select aria-label="Warehouse" className="w-auto" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          <option value="">All warehouses</option>
          {(warehouses.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
        <Checkbox label="Low stock only" checked={low} onChange={(e) => setLow(e.target.checked)} />
      </div>
      {stock.isPending ? <Spinner className="m-6" /> : stock.error ? <ErrorAlert error={stock.error} className="m-4" /> : !stock.data.length ? (
        <EmptyState icon={<Boxes className="size-6" />} title={low ? 'Nothing is running low' : 'No stocked products yet'}>
          {!low && <>Turn on “Track inventory” on a goods product, then receive a purchase order or adjust its stock.</>}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50/70 text-xs text-slate-500">
              <tr>
                <th className="px-5 py-2.5 text-left font-medium">Product</th>
                <th className="px-3 py-2.5 text-left font-medium">By warehouse</th>
                <th className="px-3 py-2.5 text-right font-medium">On hand</th>
                <th className="px-3 py-2.5 text-right font-medium">Reorder at</th>
                <th className="px-3 py-2.5 text-right font-medium">Value</th>
                <th className="px-5 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stock.data.map((r) => (
                <tr key={r.productId} className="hover:bg-slate-50/70">
                  <td className="px-5 py-2.5">
                    <Link to={`/products/${r.productId}`} className="font-medium text-slate-900 hover:text-brand-700">{r.name}</Link>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                      {r.code && <span className="font-mono">{r.code}</span>}
                      {r.trackSerial && <Badge tone="violet">Serials</Badge>}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{r.warehouses.map((w) => `${w.name}: ${Number(w.onHand)}`).join(' · ') || '—'}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className={cn('font-semibold tabular', Number(r.onHand) <= 0 ? 'text-red-600' : r.low ? 'text-amber-700' : 'text-slate-900')}>{Number(r.onHand)}</span>
                    <span className="ml-1 text-xs text-slate-500">{r.unit ?? ''}</span>
                    {r.low && <AlertTriangle className="ml-1.5 inline size-3.5 text-amber-500" aria-label="Low stock" />}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-600 tabular">{r.reorderLevel ? Number(r.reorderLevel) : '—'}</td>
                  <td className="px-3 py-2.5 text-right text-slate-700 tabular">{r.value ? inr(r.value) : '—'}</td>
                  <td className="px-5 py-2.5 text-right">
                    {can('INVENTORY', 'create') && <Button variant="ghost" size="xs" onClick={() => setAdjust(r)}><SlidersHorizontal className="size-3.5" /> Adjust</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adjust && <AdjustStockDialog open onClose={() => setAdjust(null)} productId={adjust.productId} trackSerial={adjust.trackSerial} />}
    </Card>
  );
}

function LedgerTab({ productId }: { productId?: string }) {
  const [warehouseId, setWarehouseId] = useState('');
  const warehouses = useWarehouses();
  const moves = useQuery({
    queryKey: ['inventory', 'movements', { productId, warehouseId }],
    queryFn: ({ signal }) => api<Movement[]>('/inventory/movements', { query: { productId, warehouseId: warehouseId || undefined, limit: 200 }, signal }),
  });
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
        <Select aria-label="Warehouse" className="w-auto" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          <option value="">All warehouses</option>
          {(warehouses.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
        {productId && <Link to="/inventory?tab=ledger" className="text-xs font-medium text-brand-600 hover:underline">Show all products</Link>}
        <p className="ml-auto text-xs text-slate-500">The ledger is append-only: corrections are new entries.</p>
      </div>
      {moves.isPending ? <Spinner className="m-6" /> : moves.error ? <ErrorAlert error={moves.error} className="m-4" /> : !moves.data.length ? (
        <EmptyState icon={<Receipt className="size-6" />} title="No stock movements yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50/70 text-xs text-slate-500">
              <tr>
                <th className="px-5 py-2.5 text-left font-medium">Date</th>
                <th className="px-3 py-2.5 text-left font-medium">Product</th>
                <th className="px-3 py-2.5 text-left font-medium">Movement</th>
                <th className="px-3 py-2.5 text-left font-medium">Warehouse</th>
                <th className="px-3 py-2.5 text-right font-medium">Qty</th>
                <th className="px-5 py-2.5 text-right font-medium">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {moves.data.map((m) => (
                <tr key={m.id} className="align-top hover:bg-slate-50/70">
                  <td className="px-5 py-2.5 whitespace-nowrap text-slate-600">{formatCalendarDate(m.movementDate)}</td>
                  <td className="px-3 py-2.5"><Link to={`/products/${m.product.id}`} className="text-slate-900 hover:text-brand-700">{m.product.name}</Link></td>
                  <td className="px-3 py-2.5">
                    <span className="text-slate-700">{MOVE_LABEL[m.kind] ?? m.kind}</span>
                    {m.refNumber && <span className="ml-1.5 font-mono text-xs text-slate-500">{m.refNumber}</span>}
                    {m.reason && <p className="text-xs text-slate-500">{m.reason}</p>}
                    {m.serials.length > 0 && <p className="font-mono text-[11px] text-slate-400">{m.serials.slice(0, 5).join(', ')}{m.serials.length > 5 ? ` +${m.serials.length - 5}` : ''}</p>}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">{m.warehouse.name}</td>
                  <td className={cn('px-3 py-2.5 text-right font-medium tabular', Number(m.quantity) < 0 ? 'text-red-600' : 'text-emerald-700')}>{Number(m.quantity) > 0 ? '+' : ''}{Number(m.quantity)}</td>
                  <td className="px-5 py-2.5 text-right text-slate-700 tabular">{Number(m.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function BillingTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [asOf, setAsOf] = useState(new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));
  const run = useMutation({
    mutationFn: () => api<BillingResult>('/subscriptions/billing-run', { method: 'POST', body: { asOf } }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast(r.invoiced ? `${r.invoiced} draft invoice${r.invoiced === 1 ? '' : 's'} created` : 'Nothing was due');
    },
  });
  return (
    <Card>
      <CardHeader title="Licence billing run" icon={<CalendarClock />} description="Creates draft invoices for every active licence whose next period starts on or before the date." />
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Bill periods starting on or before">{(p) => <Input {...p} type="date" className="w-48" value={asOf} onChange={(e) => setAsOf(e.target.value)} />}</Field>
          <Button loading={run.isPending} disabled={!can('INVOICE', 'create')} onClick={() => run.mutate()}><Receipt className="size-4" /> Run billing</Button>
        </div>
        <Notice tone="slate">Running it twice is safe: a period that already has an invoice is skipped. Invoices are created as drafts for you to check and issue.</Notice>
        <ErrorAlert error={run.error} />
        {run.data && (
          <div className="rounded-xl border border-slate-200">
            <p className="border-b border-slate-100 px-4 py-2.5 text-sm font-medium text-slate-900">{run.data.invoiced} invoice{run.data.invoiced === 1 ? '' : 's'} created up to {formatCalendarDate(run.data.asOf)}</p>
            <ul className="divide-y divide-slate-100 text-sm">
              {run.data.results.map((r) => (
                <li key={r.subscriptionId} className="flex items-center justify-between gap-3 px-4 py-2">
                  <Link to={`/subscriptions/${r.subscriptionId}`} className="text-slate-700 hover:text-brand-700">Licence</Link>
                  {r.invoiceId ? <Link to={`/invoices/${r.invoiceId}`} className="text-xs font-medium text-brand-600 hover:underline">Open invoice</Link> : <span className="text-xs text-red-600">{r.error}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}

export function InventoryPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? (params.get('product') ? 'ledger' : 'stock');
  const low = params.get('low') === '1';
  const summary = useQuery({ queryKey: ['inventory', 'summary'], queryFn: ({ signal }) => api<Summary>('/inventory/summary', { signal }), enabled: can('INVENTORY', 'view') });
  if (!can('INVENTORY', 'view')) return <NotFoundPage />;
  const s = summary.data;
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    setParams(next, { replace: true });
  };

  return (
    <div className="mx-auto max-w-[1400px] p-6">
      <PageHeader title="Stock" icon={<Boxes />} description="Stock on hand across warehouses, every movement, and licence billing."
        actions={(
          <>
            {can('PURCHASE_ORDER', 'create') && <Link to="/purchase-orders/new" className={buttonVariants({ variant: 'outline' })}><ShoppingCart className="size-4" /> New purchase order</Link>}
            {can('PRODUCT', 'create') && <Link to="/products/new" className={buttonVariants()}><Plus className="size-4" /> New product</Link>}
          </>
        )} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Stock value" value={s ? inrCompact(s.stockValue) : '…'} hint={s ? `${Number(s.unitsOnHand)} units in ${s.trackedProducts} products` : undefined} icon={<Wallet />} tone="green" />
        <StatCard label="Low or out of stock" value={s ? s.lowStock : '…'} hint={s ? `${s.outOfStock} out of stock` : undefined} icon={<AlertTriangle />} tone="amber" to="/inventory?low=1" />
        <StatCard label="Open purchase orders" value={s ? s.openPurchaseOrders : '…'} hint="Issued or partly received" icon={<ShoppingCart />} tone="sky" to="/purchase-orders" />
        <StatCard label="Orders to deliver" value={s ? s.ordersToDeliver : '…'} hint={s ? `${s.serialsInStock} serial numbers in stock` : undefined} icon={<PackageOpen />} tone="violet" to="/sales-orders" />
      </div>
      <Tabs className="mb-5" value={tab} onChange={(t) => set({ tab: t === 'stock' ? null : t, product: null })}
        items={[{ id: 'stock', label: 'Stock on hand' }, { id: 'ledger', label: 'Stock ledger' }, ...(can('SUBSCRIPTION', 'view') ? [{ id: 'billing' as const, label: 'Licence billing' }] : [])]} />
      {tab === 'stock' && <StockTab low={low} setLow={(v) => set({ low: v ? '1' : null })} />}
      {tab === 'ledger' && <LedgerTab productId={params.get('product') ?? undefined} />}
      {tab === 'billing' && <BillingTab />}
      <p className="mt-6 flex items-center gap-1.5 text-xs text-slate-500"><ScanBarcode className="size-3.5" aria-hidden />Serial numbers live under <Link to="/serial-numbers" className="font-medium text-brand-600 hover:underline">Serial numbers</Link>.</p>
    </div>
  );
}
