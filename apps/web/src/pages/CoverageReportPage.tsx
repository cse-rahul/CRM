import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { COVERAGE_STATUS, COVERAGE_TYPES, CoverageBadge, CoverageDialog } from '@/components/records/coverage';
import { Card, EmptyState, ErrorAlert, Input, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate } from '@/lib/format';
import type { DocLine } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface CoverageRow {
  lineId: string;
  invoice: { id: string; number: string | null; invoiceDate: string };
  account: { id: string; name: string };
  product: { id: string; name: string; category: string } | null;
  description: string; quantity: string; serials: string[];
  coverageType: string; coverageStart: string | null; coverageEnd: string | null;
  daysLeft: number | null;
  status: 'pending' | 'active' | 'due' | 'expired' | 'renewed';
  renewedBy: { lineId: string; invoiceId: string; number: string | null; coverageEnd: string | null } | null;
}
export interface CoverageReport { today: string; within: number; summary: Record<CoverageRow['status'], number>; rows: CoverageRow[]; total: number }

const ORDER: CoverageRow['status'][] = ['due', 'expired', 'pending', 'active', 'renewed'];

export function coverageQuery(params: { status?: string; type?: string; q?: string; within?: string }) {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
  return `/reports/coverage${s.size ? `?${s}` : ''}`;
}

function daysWord(n: number | null) {
  if (n === null) return '—';
  if (n === 0) return 'Ends today';
  return n > 0 ? `${n} day${n === 1 ? '' : 's'} left` : `Ended ${-n} day${n === -1 ? '' : 's'} ago`;
}

/** Hardware warranties, AMCs, subscriptions and support from issued invoices: what is due for renewal, what has lapsed. */
export function CoverageReportPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'due';
  const type = params.get('type') ?? '';
  const within = params.get('within') ?? '60';
  const [text, setText] = useState(params.get('q') ?? '');
  const [editing, setEditing] = useState<{ invoiceId: string; line: DocLine } | null>(null);
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const q = useQuery({
    queryKey: ['coverage', status, type, within, params.get('q') ?? ''],
    queryFn: ({ signal }) => api<CoverageReport>(coverageQuery({ status, type, within, q: params.get('q') ?? '' }), { signal }),
  });
  const d = q.data;
  const canEdit = can('INVOICE', 'edit');
  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <PageHeader icon={<ShieldCheck />} title="Warranty & renewals"
        description="Every issued invoice line with a warranty, AMC, subscription or support period. Due means it ends within the window you choose; a later invoice for the same customer and product marks it renewed." />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {ORDER.map((s) => (
          <button key={s} type="button" onClick={() => set('status', s === status ? 'all' : s)}
            className={cn('rounded-xl border bg-white px-4 py-3 text-left transition hover:border-brand-300', status === s ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200')}>
            <p className="text-xs text-slate-500">{COVERAGE_STATUS[s]!.label}</p>
            <p className="text-lg font-semibold tabular-nums text-slate-900">{d ? d.summary[s] : '…'}</p>
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select aria-label="Status" className="w-44" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="all">All statuses</option>
          {ORDER.map((s) => <option key={s} value={s}>{COVERAGE_STATUS[s]!.label}</option>)}
        </Select>
        <Select aria-label="Coverage type" className="w-40" value={type} onChange={(e) => set('type', e.target.value)}>
          <option value="">All kinds</option>
          {COVERAGE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </Select>
        <Select aria-label="Due within" className="w-44" value={within} onChange={(e) => set('within', e.target.value)}>
          {['30', '60', '90', '180'].map((n) => <option key={n} value={n}>Due within {n} days</option>)}
        </Select>
        <form className="flex-1" onSubmit={(e) => { e.preventDefault(); set('q', text.trim()); }}>
          <Input aria-label="Search" placeholder="Customer, product, serial or invoice number" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set('q', text.trim())} />
        </form>
      </div>
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : (
        <Card className="overflow-x-auto">
          {!d.rows.length ? (
            <EmptyState icon={<ShieldCheck />} title="Nothing here">
              Add a warranty or coverage on an invoice line (on the invoice form, or on an issued invoice&apos;s Line items tab).
            </EmptyState>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Customer</th>
                  <th className="px-4 py-2.5 font-medium">Item</th>
                  <th className="px-4 py-2.5 font-medium">Cover</th>
                  <th className="px-4 py-2.5 font-medium">From</th>
                  <th className="px-4 py-2.5 font-medium">To</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Invoice</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.rows.map((r) => (
                  <tr key={r.lineId} className="align-top">
                    <td className="px-4 py-2.5"><Link to={`/accounts/${r.account.id}`} className="font-medium text-slate-900 hover:underline">{r.account.name}</Link></td>
                    <td className="px-4 py-2.5">
                      <p className="text-slate-900">{r.description}</p>
                      <p className="text-xs text-slate-500">
                        Qty {Number(r.quantity)}{r.product && r.product.name !== r.description ? ` · ${r.product.name}` : ''}
                        {r.serials.length ? ` · S/N ${r.serials.slice(0, 3).join(', ')}${r.serials.length > 3 ? ` +${r.serials.length - 3}` : ''}` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{r.coverageType}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-700">{r.coverageStart ? formatCalendarDate(r.coverageStart) : '—'}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <p className="text-slate-700">{r.coverageEnd ? formatCalendarDate(r.coverageEnd) : '—'}</p>
                      <p className={cn('text-xs', r.status === 'due' ? 'text-amber-700' : r.status === 'expired' ? 'text-red-600' : 'text-slate-500')}>{r.status === 'renewed' ? '' : daysWord(r.daysLeft)}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <CoverageBadge status={r.status} />
                      {r.renewedBy && (
                        <Link to={`/invoices/${r.renewedBy.invoiceId}`} className="mt-1 block text-xs text-brand-700 hover:underline">
                          by {r.renewedBy.number ?? 'invoice'}{r.renewedBy.coverageEnd ? `, to ${formatCalendarDate(r.renewedBy.coverageEnd)}` : ''}
                        </Link>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <Link to={`/invoices/${r.invoice.id}?tab=lines`} className="text-brand-700 hover:underline">{r.invoice.number ?? 'Invoice'}</Link>
                      <p className="text-xs text-slate-500">{formatCalendarDate(r.invoice.invoiceDate)}</p>
                      {canEdit && (
                        <button type="button" className="mt-1 text-xs font-medium text-brand-700 hover:underline"
                          onClick={() => setEditing({ invoiceId: r.invoice.id, line: { id: r.lineId, description: r.description, coverageType: r.coverageType, coverageStart: r.coverageStart, coverageEnd: r.coverageEnd, isService: true, quantity: r.quantity, unitPrice: '0', discountPercent: '0', taxRate: '0' } })}>
                          Edit dates
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.total > d.rows.length && <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Showing {d.rows.length} of {d.total}. Narrow the search to see the rest.</p>}
        </Card>
      )}
      {editing && <CoverageDialog invoiceId={editing.invoiceId} line={editing.line} onClose={() => setEditing(null)} />}
    </div>
  );
}
