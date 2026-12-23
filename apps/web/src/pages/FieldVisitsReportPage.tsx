import { useQuery } from '@tanstack/react-query';
import { MapPinned } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card, EmptyState, ErrorAlert, Input, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCalendarDate } from '@/lib/format';
import { osmLink } from '@/lib/geo';
import { OnSiteBadge, type FieldDay, type Visit } from '@/pages/FieldDayPage';

interface Person { id: string; name: string; role: { name: string } | null }
export interface FieldReport {
  from: string; to: string;
  days: (FieldDay & { user: Person | null; visits: Visit[] })[];
  unstartedVisits: { user: Person | null; day: string; visit: Visit }[];
  summary: { user: Person; days: number; visits: number; checkedIn: number; onSite: number; offSite: number; km: string }[];
}

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** Who visited which customer on which day, checked in on site or not, and the kilometres of each day. */
export function FieldVisitsReportPage() {
  const [params, setParams] = useSearchParams();
  const to = params.get('to') ?? istToday();
  const from = params.get('from') ?? to;
  const userId = params.get('userId') ?? '';
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const q = useQuery({
    queryKey: ['field', 'report', from, to],
    queryFn: ({ signal }) => api<FieldReport>(`/reports/field-visits?from=${from}&to=${to}`, { signal }),
  });
  // Everyone comes back; the person filter is applied here so the list of people stays whole.
  const all = q.data;
  const d = all && userId ? { ...all, days: all.days.filter((x) => x.user?.id === userId), unstartedVisits: all.unstartedVisits.filter((x) => x.user?.id === userId), summary: all.summary.filter((x) => x.user.id === userId) } : all;
  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <PageHeader icon={<MapPinned />} title="Field visits (DSR)"
        description="Field days and visits of the people you follow: where the day started, each check-in against the customer's saved location, the outcome, and the kilometres."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="From" type="date" className="w-40" value={from} max={to} onChange={(e) => set('from', e.target.value)} />
            <Input aria-label="To" type="date" className="w-40" value={to} min={from} onChange={(e) => set('to', e.target.value)} />
            <Select aria-label="Person" className="w-48" value={userId} onChange={(e) => set('userId', e.target.value)}>
              <option value="">Everyone</option>
              {(all?.summary ?? []).map((s) => <option key={s.user.id} value={s.user.id}>{s.user.name}</option>)}
            </Select>
          </div>
        )} />
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : (
        <div className="space-y-4">
          <Card className="overflow-x-auto">
            {!d.summary.length ? <EmptyState icon={<MapPinned />} title="No field days or visits in this period" /> : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Person</th>
                    <th className="px-4 py-2.5 text-right font-medium">Days</th>
                    <th className="px-4 py-2.5 text-right font-medium">Visits</th>
                    <th className="px-4 py-2.5 text-right font-medium">Checked in</th>
                    <th className="px-4 py-2.5 text-right font-medium">On site</th>
                    <th className="px-4 py-2.5 text-right font-medium">Away</th>
                    <th className="px-4 py-2.5 text-right font-medium">Kilometres</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {d.summary.map((s) => (
                    <tr key={s.user.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{s.user.name}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{s.days}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{s.visits}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{s.checkedIn}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-green-700">{s.onSite}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-amber-700">{s.offSite}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{s.km}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          {d.days.map((day) => (
            <Card key={day.id}>
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 px-5 py-3">
                <p className="text-sm font-semibold text-slate-900">{day.user?.name} · {formatCalendarDate(day.day)}</p>
                <p className="text-xs text-slate-600">
                  {time(day.startAt)} from <a className="text-brand-700 hover:underline" href={osmLink(day.startLat, day.startLng)} target="_blank" rel="noreferrer">{day.startFrom.toLowerCase()}</a>
                  {' → '}{day.endAt ? time(day.endAt) : 'not ended'} · {day.vehicle} · <strong>{day.km ?? '—'} km</strong>
                  {day.manualKm ? ` (entered: ${day.manualReason ?? ''}; route ${day.routeKm ?? '—'} km)` : day.routeSource === 'ESTIMATE' ? ' (estimated)' : ''}
                </p>
              </div>
              <VisitTable visits={day.visits} />
            </Card>
          ))}
          {d.unstartedVisits.length > 0 && (
            <Card>
              <p className="border-b border-slate-100 px-5 py-3 text-sm font-semibold text-slate-900">Visits on days not started</p>
              <VisitTable visits={d.unstartedVisits.map((u) => u.visit)} who={d.unstartedVisits.map((u) => `${u.user?.name ?? ''} · ${formatCalendarDate(u.day)}`)} />
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function VisitTable({ visits, who }: { visits: Visit[]; who?: string[] }) {
  if (!visits.length) return <p className="px-5 py-3 text-sm text-slate-500">No visits.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            {who && <th className="px-5 py-2 font-medium">Who</th>}
            <th className="px-5 py-2 font-medium">Customer</th>
            <th className="px-5 py-2 font-medium">Purpose</th>
            <th className="px-5 py-2 font-medium">In / out</th>
            <th className="px-5 py-2 font-medium">Where</th>
            <th className="px-5 py-2 font-medium">Outcome</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {visits.map((v, i) => (
            <tr key={v.id} className="align-top">
              {who && <td className="px-5 py-2 text-slate-700">{who[i]}</td>}
              <td className="px-5 py-2"><Link to={`/meetings/${v.id}`} className="font-medium text-slate-900 hover:underline">{v.account?.name ?? v.title}</Link></td>
              <td className="px-5 py-2 text-slate-700">{v.visitPurpose ?? '—'}</td>
              <td className="px-5 py-2 whitespace-nowrap text-slate-700">{time(v.checkInAt)} – {time(v.checkOutAt)}</td>
              <td className="px-5 py-2">
                {v.checkInAt ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <OnSiteBadge v={v} />
                    {v.checkInLat !== null && v.checkInLng !== null && <a className="text-xs text-brand-700 hover:underline" href={osmLink(v.checkInLat, v.checkInLng)} target="_blank" rel="noreferrer">Map{v.checkInAccuracy ? ` ±${v.checkInAccuracy} m` : ''}</a>}
                  </span>
                ) : <span className="text-xs text-slate-400">Not checked in</span>}
              </td>
              <td className="px-5 py-2 text-slate-700">
                {v.outcome ?? '—'}
                {v.nextAction && <p className="text-xs text-slate-500">Next: {v.nextAction}{v.followUpDate ? ` by ${formatCalendarDate(v.followUpDate)}` : ''}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
