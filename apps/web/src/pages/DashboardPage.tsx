import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight, Boxes, CalendarClock, CheckCircle2, Circle, FileText, Handshake, PackageOpen, Phone, Plus, Receipt, Repeat, Rocket,
  ShoppingCart, Sparkles, Table2, Target, Trophy, Truck, BarChart3,
  ShieldCheck,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BarList, ChartTable, ColumnChart, type Datum } from '@/components/charts';
import { MyActivities } from '@/components/records/activities';
import { Badge, Button, Card, CardHeader, ErrorAlert, PageSkeleton, ProgressBar, Segmented, StatCard } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate, inr, inrCompact, unitName } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { VendorReport } from '@/pages/VendorReportPage';
import type { CoverageReport } from '@/pages/CoverageReportPage';
import { basisWord, TargetBar, type MyTarget } from '@/pages/TargetsPage';
import { CoverageBadge } from '@/components/records/coverage';

interface Dashboard {
  today: string;
  month: string;
  leads?: { total: number; newThisMonth: number; byStatus: { status: string; count: number }[] };
  deals?: {
    openCount: number; openValue: string; wonThisMonth: { count: number; value: string };
    pipeline: { id: string; name: string; stages: { id: string; name: string; kind: string; count: number; value: string }[] } | null;
    closingSoon: { id: string; name: string; amount: string | null; closingDate: string; stage: { name: string }; account: { id: string; name: string } | null }[];
  };
  quotes?: { pendingCount: number; pendingValue: string };
  invoices?: { issuedThisMonth: { count: number; value: string }; drafts: number; byMonth: { month: string; value: string; count: number }[] };
  licences?: {
    renewalsDue90: number;
    renewals: { lineId: string; description: string; product: { id: string; name: string } | null; order: { id: string; number: string | null }; account: { id: string; name: string } | null; quantity: string; unitPrice: string; termEnd: string; daysLeft: number }[];
  };
  inventory?: {
    trackedProducts: number; unitsOnHand: string; stockValue: string; lowStock: number; outOfStock: number; serialsInStock: number;
    openPurchaseOrders: number; ordersToDeliver: number;
    lowStockItems: { productId: string; name: string; onHand: string; reorderLevel: string | null; unit: string | null }[];
  };
  setup: { issuingEntities: number; products: number; users: number; accounts: number };
}

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function ChartCard({ title, description, icon, data, labelHeader, valueHeader, children, action }: {
  title: string; description?: string; icon: ReactNode; data: Datum[]; labelHeader: string; valueHeader: string; children: ReactNode; action?: ReactNode;
}) {
  const [mode, setMode] = useState<'chart' | 'table'>('chart');
  return (
    <Card>
      <CardHeader title={title} description={description} icon={icon} actions={(
        <>
          {action}
          <Segmented label={`${title} view`} value={mode} onChange={setMode}
            items={[{ id: 'chart', label: <BarChart3 className="size-3.5" />, title: 'Chart' }, { id: 'table', label: <Table2 className="size-3.5" />, title: 'Table' }]} />
        </>
      )} />
      <div className="px-5 py-4">{mode === 'chart' ? children : <ChartTable data={data} labelHeader={labelHeader} valueHeader={valueHeader} />}</div>
    </Card>
  );
}

function Onboarding({ d, force }: { d: Dashboard; force: boolean }) {
  const { hasSystem, can } = useAuth();
  const [hidden, setHidden] = useState(() => localStorage.getItem('crm.onboarding') === 'hidden');
  const steps = [
    { done: d.setup.issuingEntities > 0, label: 'Add your company and GSTIN', hint: 'Numbers and taxes on quotes and invoices come from it.', to: '/settings/entities', show: hasSystem('settings.manage') },
    { done: d.setup.products > 0, label: 'Add your products and services', hint: 'With HSN/SAC, GST rate and price.', to: '/products/new', show: can('PRODUCT', 'create') },
    { done: d.setup.accounts > 0, label: 'Add your first customer', hint: 'Or convert a lead when it qualifies.', to: '/accounts/new', show: can('ACCOUNT', 'create') },
    { done: (d.deals?.openCount ?? 0) + (d.deals?.wonThisMonth.count ?? 0) > 0, label: 'Track a deal in the pipeline', hint: 'Drag it across stages as it moves.', to: '/deals/new', show: can('DEAL', 'create') },
    { done: d.setup.users > 1, label: 'Invite your team', hint: 'Give each person a role and a profile.', to: '/settings/users', show: hasSystem('users.manage') },
  ].filter((s) => s.show);
  const done = steps.filter((s) => s.done).length;
  if (!steps.length || (done === steps.length && !force) || (hidden && !force)) return null;
  return (
    <Card className="relative mb-6 overflow-hidden border-brand-200/60">
      <div className="absolute inset-y-0 right-0 hidden w-1/3 bg-gradient-to-l from-brand-50 to-transparent md:block" aria-hidden />
      <div className="relative grid grid-cols-1 gap-6 p-5 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div>
          <span className="grid size-10 place-items-center rounded-xl bg-brand-600 text-white shadow-sm shadow-brand-600/30"><Rocket className="size-5" aria-hidden /></span>
          <h2 className="mt-3 font-semibold text-slate-900">Get set up</h2>
          <p className="mt-1 text-sm text-slate-500">{done} of {steps.length} done. A few minutes and you are ready to quote and bill.</p>
          <ProgressBar value={(done / steps.length) * 100} className="mt-3" label="Setup progress" />
          <button type="button" className="mt-3 cursor-pointer text-xs text-slate-500 hover:text-slate-800" onClick={() => { localStorage.setItem('crm.onboarding', 'hidden'); setHidden(true); }}>
            Hide for now
          </button>
        </div>
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {steps.map((s) => (
            <li key={s.label}>
              <Link to={s.to} className={cn('flex h-full items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors',
                s.done ? 'border-emerald-100 bg-emerald-50/50' : 'border-slate-200 bg-white hover:border-brand-300 hover:shadow-card')}>
                {s.done ? <CheckCircle2 className="mt-0.5 size-4.5 shrink-0 text-emerald-600" aria-label="Done" /> : <Circle className="mt-0.5 size-4.5 shrink-0 text-slate-300" aria-label="To do" />}
                <span>
                  <span className={cn('block text-sm font-medium', s.done ? 'text-slate-500 line-through' : 'text-slate-900')}>{s.label}</span>
                  <span className="block text-xs text-slate-500">{s.hint}</span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

export function DashboardPage() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: ({ signal }) => api<Dashboard>('/dashboard', { signal }) });
  const vendors = useQuery({
    queryKey: ['reports', 'vendors', 'thisMonth'],
    queryFn: ({ signal }) => api<VendorReport>('/reports/vendors?period=thisMonth', { signal }),
    enabled: can('PURCHASE_ORDER', 'view') || can('INVOICE', 'view'),
  });
  const target = useQuery({ queryKey: ['targets', 'me'], queryFn: ({ signal }) => api<MyTarget>('/targets/me', { signal }) });
  const renewals = useQuery({
    queryKey: ['coverage', 'due', '', '60', ''],
    queryFn: ({ signal }) => api<CoverageReport>('/reports/coverage?status=due&within=60', { signal }),
    enabled: can('INVOICE', 'view'),
  });
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <div className="p-6"><ErrorAlert error={q.error} /></div>;
  const d = q.data;
  const firstName = (user?.name ?? '').split(/\s+/)[0];

  const stageData: Datum[] = (d.deals?.pipeline?.stages ?? []).map((s) => ({
    key: s.id, label: s.name, value: Number(s.value), display: inrCompact(s.value), detail: `${s.count} deal${s.count === 1 ? '' : 's'} · ${inr(s.value)}`,
  }));
  const revenue: Datum[] = (d.invoices?.byMonth ?? []).map((m) => ({
    key: m.month, label: MONTH.format(new Date(`${m.month}-01T00:00:00Z`)), value: Number(m.value), display: inrCompact(m.value),
    detail: `${m.count} invoice${m.count === 1 ? '' : 's'} · ${inr(m.value)}`,
  }));
  const leadData: Datum[] = (d.leads?.byStatus ?? []).map((s) => ({ key: s.status, label: s.status, value: s.count, display: String(s.count) }));
  const quick = [
    { module: 'LEAD', label: 'Lead', to: '/leads/new', icon: Target },
    { module: 'DEAL', label: 'Deal', to: '/deals/new', icon: Handshake },
    { module: 'TASK', label: 'Task', to: '/tasks/new', icon: CheckCircle2 },
    { module: 'MEETING', label: 'Meeting', to: '/meetings/new', icon: CalendarClock },
    { module: 'CALL', label: 'Call', to: '/calls/new', icon: Phone },
    { module: 'QUOTE', label: 'Quote', to: '/quotes/new', icon: FileText },
    { module: 'INVOICE', label: 'Invoice', to: '/invoices/new', icon: Receipt },
  ].filter((x) => can(x.module, 'create'));

  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-500">{formatCalendarDate(d.today)}</p>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-slate-900">{greeting()}{firstName ? `, ${firstName}` : ''}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {quick.map((x) => (
            <Button key={x.module} variant="outline" size="sm" onClick={() => navigate(x.to)}><Plus className="size-3.5" /><x.icon className="size-3.5 text-slate-400" />{x.label}</Button>
          ))}
        </div>
      </div>

      {params.get('welcome') && (
        <div className="mb-6 flex items-center gap-3 rounded-xl bg-gradient-to-r from-brand-600 to-brand-500 px-5 py-4 text-white shadow-sm">
          <Sparkles className="size-5 shrink-0" aria-hidden />
          <p className="text-sm"><strong className="font-semibold">Your workspace is ready.</strong> Follow the steps below to start quoting and billing.</p>
        </div>
      )}
      <Onboarding d={d} force={!!params.get('welcome')} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {d.deals && <StatCard label="Open pipeline" value={inrCompact(d.deals.openValue)} hint={`${d.deals.openCount} open deal${d.deals.openCount === 1 ? '' : 's'}`} icon={<Handshake />} to="/deals" />}
        {d.deals && <StatCard label="Won this month" value={inrCompact(d.deals.wonThisMonth.value)} hint={`${d.deals.wonThisMonth.count} deal${d.deals.wonThisMonth.count === 1 ? '' : 's'} closed`} icon={<Trophy />} tone="green" />}
        {d.invoices && <StatCard label="Invoiced this month" value={inrCompact(d.invoices.issuedThisMonth.value)} hint={`${d.invoices.issuedThisMonth.count} issued · ${d.invoices.drafts} draft${d.invoices.drafts === 1 ? '' : 's'}`} icon={<Receipt />} tone="sky" to="/invoices" />}
        {d.quotes && <StatCard label="Quotes awaiting answer" value={d.quotes.pendingCount} hint={`${inrCompact(d.quotes.pendingValue)} in draft or sent`} icon={<FileText />} tone="violet" to="/quotes" />}
        {d.leads && <StatCard label="New leads this month" value={d.leads.newThisMonth} hint={`${d.leads.total} leads in all`} icon={<Target />} tone="amber" to="/leads" />}
        {d.licences && <StatCard label="Licence renewals" value={d.licences.renewalsDue90} hint="Customer licences ending in 90 days" icon={<Repeat />} tone="brand" />}
        {d.inventory && <StatCard label="Stock value" value={inrCompact(d.inventory.stockValue)} hint={`${Number(d.inventory.unitsOnHand)} units · ${d.inventory.lowStock} low`} icon={<Boxes />} tone="green" to="/inventory" />}
      </div>

      {user && <div className="mt-6"><MyActivities userId={user.id} /></div>}

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        {d.deals?.pipeline && (
          <div className="xl:col-span-2">
            <ChartCard title="Pipeline by stage" description={`${d.deals.pipeline.name} · deal value`} icon={<Handshake />} data={stageData} labelHeader="Stage" valueHeader="Value"
              action={<Link to="/deals?mode=kanban" className="hidden text-xs font-medium text-brand-600 hover:underline sm:inline">Open board</Link>}>
              <BarList data={stageData} emptyText="No deals yet. Add one to see your pipeline." onSelect={() => navigate('/deals?mode=kanban')} />
            </ChartCard>
          </div>
        )}
        {d.leads && (
          <ChartCard title="Leads by status" icon={<Target />} data={leadData} labelHeader="Status" valueHeader="Leads">
            <BarList data={leadData.slice(0, 8)} emptyText="No leads yet." />
          </ChartCard>
        )}
        {d.invoices && (
          <div className="xl:col-span-2">
            <ChartCard title="Invoiced revenue" description="Issued invoices, last 6 months" icon={<Receipt />} data={revenue} labelHeader="Month" valueHeader="Invoiced">
              <ColumnChart data={revenue} />
            </ChartCard>
          </div>
        )}
        {d.deals && (
          <Card>
            <CardHeader title="Closing in 30 days" icon={<CalendarClock />} />
            {d.deals.closingSoon.length ? (
              <ul className="divide-y divide-slate-100">
                {d.deals.closingSoon.map((x) => (
                  <li key={x.id}>
                    <Link to={`/deals/${x.id}`} className="flex items-center gap-3 px-5 py-2.5 hover:bg-slate-50">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{x.name}</p>
                        <p className="truncate text-xs text-slate-500">{x.account?.name ?? 'No account'} · {x.stage.name}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-medium text-slate-900 tabular">{x.amount ? inrCompact(x.amount) : '—'}</p>
                        <p className="text-xs text-slate-500">{formatCalendarDate(x.closingDate)}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="px-5 py-8 text-center text-sm text-slate-400">Nothing due to close this month.</p>}
          </Card>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        {d.licences && (
          <Card className="xl:col-span-2">
            <CardHeader title="Renewals due" description="Customer licences on confirmed orders ending in the next 90 days" icon={<Repeat />} />
            {d.licences.renewals.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr className="border-b border-slate-100">
                      <th className="px-5 py-2 text-left font-medium">Product</th>
                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                      <th className="px-3 py-2 text-right font-medium">Qty</th>
                      <th className="px-3 py-2 text-left font-medium">Ends</th>
                      <th className="px-5 py-2 text-right font-medium">Renews</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {d.licences.renewals.map((s) => (
                      <tr key={s.lineId} className="hover:bg-slate-50">
                        <td className="px-5 py-2.5">
                          <Link to={`/sales-orders/${s.order.id}`} className="font-medium text-slate-900 hover:text-brand-700">{s.product?.name ?? s.description}</Link>
                          <span className="ml-2 font-mono text-xs text-slate-400">{s.order.number}</span>
                        </td>
                        <td className="px-3 py-2.5">{s.account ? <Link to={`/accounts/${s.account.id}`} className="text-slate-600 hover:text-brand-700">{s.account.name}</Link> : '—'}</td>
                        <td className="px-3 py-2.5 text-right tabular">{Number(s.quantity)}</td>
                        <td className="px-3 py-2.5 text-slate-600">{formatCalendarDate(s.termEnd)}</td>
                        <td className="px-5 py-2.5 text-right">
                          <Badge tone={s.daysLeft < 0 ? 'red' : s.daysLeft <= 30 ? 'amber' : 'slate'}>{s.daysLeft < 0 ? `${-s.daysLeft}d overdue` : `in ${s.daysLeft}d`}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="px-5 py-8 text-center text-sm text-slate-400">No renewals in the next 90 days.</p>}
          </Card>
        )}
        {d.inventory && (
          <Card>
            <CardHeader title="Inventory" icon={<Boxes />} actions={<Link to="/inventory" className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline">Stock <ArrowUpRight className="size-3" /></Link>} />
            <div className="grid grid-cols-2 gap-px bg-slate-100">
              {[
                { label: 'Open POs', value: d.inventory.openPurchaseOrders, icon: ShoppingCart, to: '/purchase-orders' },
                { label: 'Orders to deliver', value: d.inventory.ordersToDeliver, icon: PackageOpen, to: '/sales-orders' },
                { label: 'Low stock', value: d.inventory.lowStock, icon: Boxes, to: '/inventory?low=1' },
                { label: 'Serials in stock', value: d.inventory.serialsInStock, icon: Boxes, to: '/serial-numbers' },
              ].map((x) => (
                <Link key={x.label} to={x.to} className="bg-white px-5 py-3 hover:bg-slate-50">
                  <p className="text-xs text-slate-500">{x.label}</p>
                  <p className="text-lg font-semibold text-slate-900 tabular">{x.value}</p>
                </Link>
              ))}
            </div>
            {d.inventory.lowStockItems.length > 0 && (
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {d.inventory.lowStockItems.map((p) => (
                  <li key={p.productId}>
                    <Link to={`/products/${p.productId}`} className="flex items-center justify-between gap-3 px-5 py-2 text-sm hover:bg-slate-50">
                      <span className="truncate text-slate-700">{p.name}</span>
                      <Badge tone={Number(p.onHand) <= 0 ? 'red' : 'amber'}>{Number(p.onHand)} {unitName(p.unit)} left</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        {target.data && (target.data.month.target || target.data.quarter.target) && (
          <Card>
            <CardHeader title="My target" description={`On ${basisWord(target.data.basis)}`} icon={<Trophy />}
              actions={<Link to="/targets" className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline">All targets <ArrowUpRight className="size-3" /></Link>} />
            <div className="space-y-4 px-5 pb-5">
              {[{ name: 'This month', c: target.data.month }, { name: 'This quarter', c: target.data.quarter }].map(({ name, c }) => (
                <div key={name}>
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="text-slate-600">{name} <span className="text-xs text-slate-400">{c.label}</span></span>
                    <span className="tabular-nums text-slate-900">{inr(c.achieved)}{c.target && <span className="text-xs text-slate-500"> of {inr(c.target)}</span>}</span>
                  </div>
                  {c.target ? <TargetBar percent={c.percent} className="mt-1.5" /> : <p className="text-xs text-slate-400">No target set</p>}
                  {c.percent !== null && <p className="mt-0.5 text-right text-xs font-medium text-slate-700">{c.percent}%</p>}
                </div>
              ))}
            </div>
          </Card>
        )}
        {renewals.data && renewals.data.summary.due + renewals.data.summary.expired > 0 && (
          <Card>
            <CardHeader title="Warranty & renewals due" description={`Ending in the next ${renewals.data.within} days; ${renewals.data.summary.expired} already expired`} icon={<ShieldCheck />}
              actions={<Link to="/reports/coverage" className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline">Register <ArrowUpRight className="size-3" /></Link>} />
            <ul className="divide-y divide-slate-100">
              {renewals.data.rows.slice(0, 5).map((r) => (
                <li key={r.lineId}>
                  <Link to={`/invoices/${r.invoice.id}?tab=lines`} className="flex items-center justify-between gap-3 px-5 py-2 text-sm hover:bg-slate-50">
                    <span className="min-w-0 truncate text-slate-700"><span className="font-medium text-slate-900">{r.account.name}</span> · {r.coverageType} · {r.description}</span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-slate-500">{r.coverageEnd && formatCalendarDate(r.coverageEnd)}<CoverageBadge status={r.status} /></span>
                  </Link>
                </li>
              ))}
              {!renewals.data.rows.length && <li className="px-5 py-3 text-sm text-slate-500">Nothing ends in the next {renewals.data.within} days.</li>}
            </ul>
          </Card>
        )}
        {vendors.data && vendors.data.vendors.some((v) => v.vendorId) && (
          <Card>
            <CardHeader title="Top vendors this month" description="Sales of each vendor's goods, before GST" icon={<Truck />}
              actions={<Link to="/reports/vendors" className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline">All vendors <ArrowUpRight className="size-3" /></Link>} />
            <ul className="divide-y divide-slate-100">
              {vendors.data.vendors.filter((v) => v.vendorId).slice(0, 5).map((v) => (
                <li key={v.vendorId}>
                  <Link to={`/vendors/${v.vendorId}`} className="flex items-center justify-between gap-3 px-5 py-2 text-sm hover:bg-slate-50">
                    <span className="truncate text-slate-700">{v.name}</span>
                    <span className="tabular-nums text-slate-900">{inr(vendors.data.sees.sales ? v.sales : v.purchases)}{v.marginPercent !== null && <span className="ml-2 text-xs text-slate-500">{v.marginPercent}% margin</span>}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
