import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Truck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BarList, ColumnChart, type Datum } from '@/components/charts';
import { DATE_PERIODS } from '@/components/records/FilterPanel';
import { Card, CardHeader, ErrorAlert, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { inr, inrCompact } from '@/lib/format';

export interface VendorRow {
  vendorId: string | null; name: string; purchases: string; purchaseOrders: number; openPurchaseOrders: number;
  sales: string; units: string; cost: string; margin: string; marginPercent: string | null; costEstimated: boolean;
  topProducts: { productId: string; name: string; sales: string; units: string }[];
}
export interface VendorReport {
  from: string; to: string; period: string | null; sees: { purchases: boolean; sales: boolean };
  totals: { purchases: string; sales: string; cost: string; margin: string }; vendors: VendorRow[];
}
export interface VendorTrend { vendorId: string; months: { start: string; label: string; purchases: string; sales: string; margin: string; marginPercent: string | null }[] }

const PAST = DATE_PERIODS.map((g) => ({ ...g, items: g.items.filter((p) => !p.value.startsWith('next') && p.value !== 'tomorrow') }));
const keyOf = (v: VendorRow) => v.vendorId ?? 'none';

/**
 * The dashboard's vendor section: pick a vendor and see what was bought from it and sold of its goods in the period,
 * the margin, its last six months and its best-selling products. Sales are credited through the purchase orders made
 * for each sales order, else the product's preferred vendor.
 */
export function VendorDashboard() {
  const [period, setPeriod] = useState('thisMonth');
  const [picked, setPicked] = useState('');
  const q = useQuery({
    queryKey: ['reports', 'vendors', period],
    queryFn: ({ signal }) => api<VendorReport>(`/reports/vendors?period=${encodeURIComponent(period)}`, { signal }),
  });
  const vendors = q.data?.vendors ?? [];
  const chosen = vendors.find((v) => keyOf(v) === picked) ?? vendors.find((v) => v.vendorId) ?? vendors[0];
  const id = chosen ? keyOf(chosen) : picked;
  const trend = useQuery({
    queryKey: ['reports', 'vendors', 'trend', id],
    queryFn: ({ signal }) => api<VendorTrend>(`/reports/vendors/trend?vendorId=${id}&months=6`, { signal }),
    enabled: !!id,
  });
  const sees = q.data?.sees ?? { purchases: false, sales: false };
  const series: Datum[] = (trend.data?.months ?? []).map((m) => {
    const value = sees.sales ? m.sales : m.purchases;
    return { key: m.start, label: m.label, value: Number(value), display: inrCompact(value), detail: sees.sales ? `Bought ${inr(m.purchases)}${m.marginPercent ? ` · ${m.marginPercent}% margin` : ''}` : undefined };
  });
  const products: Datum[] = (chosen?.topProducts ?? []).map((p) => ({ key: p.productId, label: p.name, value: Number(p.sales), display: inrCompact(p.sales), detail: `${p.units} units · ${inr(p.sales)}` }));
  return (
    <Card className="mt-6">
      <CardHeader title="Vendor performance" icon={<Truck />} description="What you bought from a vendor and what you sold of its goods, before GST"
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Vendor" className="w-56" value={id} onChange={(e) => setPicked(e.target.value)} disabled={!vendors.length}>
              {!vendors.length && <option value="">No vendor activity</option>}
              {vendors.map((v) => <option key={keyOf(v)} value={keyOf(v)}>{v.name}</option>)}
            </Select>
            <Select aria-label="Period" className="w-44" value={period} onChange={(e) => setPeriod(e.target.value)}>
              {PAST.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</optgroup>)}
            </Select>
          </div>
        )} />
      <div className="px-5 pb-5">
        {q.isPending ? <Skeleton className="h-40" /> : q.error ? <ErrorAlert error={q.error} /> : !chosen ? (
          <p className="py-6 text-center text-sm text-slate-500">Nothing bought or sold in this period.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                { label: 'Purchases', value: inr(chosen.purchases), sub: `${chosen.purchaseOrders} PO${chosen.purchaseOrders === 1 ? '' : 's'} · ${chosen.openPurchaseOrders} open`, show: sees.purchases },
                { label: 'Sales of its goods', value: inr(chosen.sales), sub: `${chosen.units} units`, show: sees.sales },
                { label: 'Cost', value: inr(chosen.cost), sub: chosen.costEstimated ? 'Partly from purchase price' : 'From purchase orders', show: sees.sales },
                { label: 'Margin', value: inr(chosen.margin), sub: chosen.marginPercent !== null ? `${chosen.marginPercent}% of sales` : '—', show: sees.sales },
              ].filter((x) => x.show).map((x) => (
                <div key={x.label} className="rounded-lg border border-slate-100 px-4 py-3">
                  <p className="text-xs text-slate-500">{x.label}</p>
                  <p className="text-lg font-semibold tabular-nums text-slate-900">{x.value}</p>
                  <p className="text-xs text-slate-500">{x.sub}</p>
                </div>
              ))}
            </div>
            <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-xs font-medium text-slate-500">{sees.sales ? 'Sales' : 'Purchases'}, last 6 months</p>
                {trend.isPending ? <Skeleton className="h-44" /> : <ColumnChart data={series} />}
              </div>
              <div>
                <p className="mb-2 text-xs font-medium text-slate-500">Top products</p>
                <BarList data={products} emptyText="No sales of this vendor's goods in the period" />
              </div>
            </div>
            {chosen.vendorId && (
              <Link to={`/vendors/${chosen.vendorId}`} className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline">
                Open {chosen.name} <ArrowUpRight className="size-3" />
              </Link>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
