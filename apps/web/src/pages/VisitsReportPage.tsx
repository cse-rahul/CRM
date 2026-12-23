import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, FileText, MapPin } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, EmptyState, ErrorAlert, Input, Menu, MenuItem, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate } from '@/lib/format';

interface Person { id: string; name: string; role: { name: string } | null }
export interface VisitReport {
  from: string; to: string; users: Person[];
  visits: {
    id: string; day: string; startsAt: string; title: string; status: string; type: string; purpose: string | null; outcome: string | null;
    nextAction: string | null; followUpDate: string | null; user: Person | null;
    customer: { kind: 'account' | 'lead'; id: string; name: string } | null; contact: { id: string; name: string } | null;
  }[];
  people: { user: Person; visits: number; customers: number; held: number }[];
  purposes: { purpose: string; count: number }[];
}

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

/** Day by day, whom each salesperson met and for what: the meetings of the people the viewer follows. */
export function VisitsReportPage() {
  const [params, setParams] = useSearchParams();
  const to = params.get('to') ?? istToday();
  const from = params.get('from') ?? to;
  const userId = params.get('userId') ?? '';
  const type = params.get('type') ?? '';
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const qs = new URLSearchParams({ from, to, ...(userId ? { userId } : {}), ...(type ? { type } : {}) });
  const q = useQuery({ queryKey: ['reports', 'visits', qs.toString()], queryFn: ({ signal }) => api<VisitReport>(`/reports/visits?${qs}`, { signal }) });
  const d = q.data;
  const { can } = useAuth();
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const exportAs = async (format: 'xlsx' | 'csv') => {
    setExporting(true);
    try {
      await downloadFile(`/reports/visits/export?${qs}&format=${format}`, `customer-visits-${from}-to-${to}.${format}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Export failed', 'error');
    } finally {
      setExporting(false);
    }
  };
  const days = d ? [...new Set(d.visits.map((v) => v.day))] : [];
  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <PageHeader icon={<MapPin />} title="Customer visits" description="Whom each salesperson met and why, from their meetings."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="From" type="date" className="w-40" value={from} max={to} onChange={(e) => set('from', e.target.value)} />
            <Input aria-label="To" type="date" className="w-40" value={to} min={from} onChange={(e) => set('to', e.target.value)} />
            <Select aria-label="Salesperson" className="w-44" value={userId} onChange={(e) => set('userId', e.target.value)}>
              <option value="">Everyone</option>
              {(d?.users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
            <Select aria-label="Type" className="w-36" value={type} onChange={(e) => set('type', e.target.value)}>
              <option value="">All types</option>
              {['Field visit', 'Meeting', 'Online'].map((t) => <option key={t}>{t}</option>)}
            </Select>
            {can('MEETING', 'export') && (
              <Menu button={(t) => <Button variant="outline" loading={exporting} disabled={!d?.visits.length} onClick={t}><Download className="size-4" /> Export</Button>}>
                {(close) => (
                  <>
                    <MenuItem icon={<FileSpreadsheet />} onClick={() => { close(); void exportAs('xlsx'); }}>Excel (.xlsx)</MenuItem>
                    <MenuItem icon={<FileText />} onClick={() => { close(); void exportAs('csv'); }}>CSV</MenuItem>
                  </>
                )}
              </Menu>
            )}
          </div>
        )} />
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : !d.visits.length ? (
        <Card><EmptyState icon={<MapPin />} title="No visits in this period">Visits are meetings: add one with the customer and the purpose.</EmptyState></Card>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Salesperson</th>
                    <th className="px-4 py-2.5 text-right font-medium">Visits</th>
                    <th className="px-4 py-2.5 text-right font-medium">Customers</th>
                    <th className="px-4 py-2.5 text-right font-medium">Held</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {d.people.map((p) => (
                    <tr key={p.user.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{p.user.name}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{p.visits}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{p.customers}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{p.held}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card className="px-4 py-3">
              <p className="mb-2 text-xs font-medium text-slate-500">By purpose</p>
              <ul className="space-y-1.5 text-sm">
                {d.purposes.map((p) => (
                  <li key={p.purpose} className="flex items-center justify-between gap-3">
                    <span className="text-slate-700">{p.purpose}</span><span className="tabular-nums font-medium text-slate-900">{p.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          {days.map((day) => (
            <Card key={day} className="overflow-x-auto">
              <p className="border-b border-slate-100 px-5 py-3 text-sm font-semibold text-slate-900">{formatCalendarDate(day)}</p>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-5 py-2 font-medium">Time</th>
                    <th className="px-5 py-2 font-medium">Salesperson</th>
                    <th className="px-5 py-2 font-medium">Customer</th>
                    <th className="px-5 py-2 font-medium">Purpose</th>
                    <th className="px-5 py-2 font-medium">Outcome / next step</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {d.visits.filter((v) => v.day === day).map((v) => (
                    <tr key={v.id} className="align-top">
                      <td className="whitespace-nowrap px-5 py-2 text-slate-600">{time(v.startsAt)}</td>
                      <td className="px-5 py-2 text-slate-700">{v.user?.name ?? '—'}</td>
                      <td className="px-5 py-2">
                        <Link to={`/meetings/${v.id}`} className="font-medium text-slate-900 hover:underline">{v.customer?.name ?? v.title}</Link>
                        {v.contact && <p className="text-xs text-slate-500">{v.contact.name}</p>}
                        <p className="mt-0.5 flex gap-1"><Badge tone="slate">{v.type}</Badge>{v.status !== 'Held' && <Badge tone="amber">{v.status}</Badge>}</p>
                      </td>
                      <td className="px-5 py-2 text-slate-700">{v.purpose ?? '—'}</td>
                      <td className="px-5 py-2 text-slate-700">
                        {v.outcome ?? '—'}
                        {v.nextAction && <p className="text-xs text-slate-500">Next: {v.nextAction}{v.followUpDate ? ` by ${formatCalendarDate(v.followUpDate)}` : ''}</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
