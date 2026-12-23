import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Truck } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DATE_PERIODS } from '@/components/records/FilterPanel';
import { Badge, Card, EmptyState, ErrorAlert, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { inr } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface VendorRow {
  vendorId: string | null; name: string; purchases: string; purchaseOrders: number; openPurchaseOrders: number;
  sales: string; units: string; cost: string; margin: string; marginPercent: string | null; costEstimated: boolean;
  topProducts: { productId: string; name: string; sales: string; units: string }[];
}
export interface VendorReport {
  from: string; to: string; period: string | null; sees: { purchases: boolean; sales: boolean };
  totals: { purchases: string; sales: string; cost: string; margin: string }; vendors: VendorRow[];
}

const PAST = DATE_PERIODS.map((g) => ({ ...g, items: g.items.filter((p) => !p.value.startsWith('next') && p.value !== 'tomorrow') }));

/** Vendor-wise buying and selling: what we bought from each vendor and what we sold of it, with the margin. */
export function VendorReportPage() {
  const [params, setParams] = useSearchParams();
  const period = params.get('period') ?? 'thisMonth';
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['reports', 'vendors', period],
    queryFn: ({ signal }) => api<VendorReport>(`/reports/vendors?period=${encodeURIComponent(period)}`, { signal }),
  });
  const d = q.data;
  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <PageHeader icon={<Truck />} title="Vendor performance"
        description="What you bought from each vendor and what you sold of it, before GST. Sales are credited through the purchase orders made for each sales order, else the product's preferred vendor."
        actions={(
          <Select aria-label="Period" className="w-56" value={period} onChange={(e) => setParams({ period: e.target.value })}>
            {PAST.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</optgroup>)}
          </Select>
        )} />
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: 'Purchases', value: d.totals.purchases, show: d.sees.purchases },
              { label: 'Sales of vendor goods', value: d.totals.sales, show: d.sees.sales },
              { label: 'Cost', value: d.totals.cost, show: d.sees.sales },
              { label: 'Margin', value: d.totals.margin, show: d.sees.sales },
            ].filter((x) => x.show).map((x) => (
              <Card key={x.label} className="px-4 py-3">
                <p className="text-xs text-slate-500">{x.label}</p>
                <p className="text-lg font-semibold tabular-nums text-slate-900">{inr(x.value)}</p>
              </Card>
            ))}
          </div>
          <Card className="overflow-x-auto">
            {!d.vendors.length ? <EmptyState title="Nothing bought or sold in this period">{`${d.from} to ${d.to}`}</EmptyState> : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Vendor</th>
                    {d.sees.purchases && <><th className="px-4 py-2 text-right font-medium">Purchases</th><th className="px-4 py-2 text-right font-medium">POs (open)</th></>}
                    {d.sees.sales && <><th className="px-4 py-2 text-right font-medium">Sales</th><th className="px-4 py-2 text-right font-medium">Units sold</th><th className="px-4 py-2 text-right font-medium">Cost</th><th className="px-4 py-2 text-right font-medium">Margin</th></>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {d.vendors.map((v) => {
                    const key = v.vendorId ?? 'none';
                    const expanded = open === key;
                    return (
                      <Fragment key={key}>
                        <tr className="hover:bg-slate-50">
                          <td className="px-4 py-2">
                            <div className="flex items-center gap-1.5">
                              {v.topProducts.length > 0 && (
                                <button type="button" aria-label={`${expanded ? 'Hide' : 'Show'} products of ${v.name}`} className="cursor-pointer text-slate-400 hover:text-slate-700" onClick={() => setOpen(expanded ? null : key)}>
                                  {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                                </button>
                              )}
                              {v.vendorId ? <Link to={`/vendors/${v.vendorId}`} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{v.name}</Link> : <span className="text-slate-500">{v.name}</span>}
                            </div>
                          </td>
                          {d.sees.purchases && <><td className="px-4 py-2 text-right tabular-nums">{inr(v.purchases)}</td><td className="px-4 py-2 text-right tabular-nums">{v.purchaseOrders} ({v.openPurchaseOrders})</td></>}
                          {d.sees.sales && (
                            <>
                              <td className="px-4 py-2 text-right tabular-nums">{inr(v.sales)}</td>
                              <td className="px-4 py-2 text-right tabular-nums">{Number(v.units)}</td>
                              <td className="px-4 py-2 text-right tabular-nums">{inr(v.cost)}{v.costEstimated && <span title="Partly from the product's purchase price" className="ml-1 text-slate-400">*</span>}</td>
                              <td className={cn('px-4 py-2 text-right tabular-nums', Number(v.margin) < 0 && 'text-red-600')}>
                                {inr(v.margin)} {v.marginPercent !== null && <Badge tone={Number(v.marginPercent) < 0 ? 'red' : 'slate'}>{v.marginPercent}%</Badge>}
                              </td>
                            </>
                          )}
                        </tr>
                        {expanded && v.topProducts.map((p) => (
                          <tr key={p.productId} className="bg-slate-50/60 text-xs text-slate-600">
                            <td className="py-1.5 pr-4 pl-12"><Link to={`/products/${p.productId}`} className="hover:underline">{p.name}</Link></td>
                            {d.sees.purchases && <td colSpan={2} />}
                            <td className="px-4 py-1.5 text-right tabular-nums">{inr(p.sales)}</td>
                            <td className="px-4 py-1.5 text-right tabular-nums">{Number(p.units)}</td>
                            <td colSpan={2} />
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
          {d.vendors.some((v) => v.costEstimated) && <p className="mt-2 text-xs text-slate-500">* Some cost is the product&apos;s purchase price, because those goods were not bought on a purchase order for the sale.</p>}
        </>
      )}
    </div>
  );
}
