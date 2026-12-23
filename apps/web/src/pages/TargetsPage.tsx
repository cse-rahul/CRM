import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trophy } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Button, Card, EmptyState, ErrorAlert, Input, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { inr, inrCompact } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface TargetCell { start: string; label: string; target: string | null; achieved: string; percent: number | null; ownTarget?: boolean }
export interface TargetBoard {
  fy: number; label: string; basis: 'TAXABLE' | 'GRAND_TOTAL'; canManage: boolean; today: string;
  months: { start: string; label: string }[]; quarters: { start: string; label: string }[];
  users: { user: { id: string; name: string; role: string | null }; months: TargetCell[]; quarters: TargetCell[]; year: { target: string | null; achieved: string; percent: number | null } }[];
  totals: { target: string; achieved: string; percent: number | null };
}
export interface MyTarget {
  basis: 'TAXABLE' | 'GRAND_TOTAL'; today: string;
  month: { start: string; label: string; target: string | null; achieved: string; percent: number | null };
  quarter: { start: string; label: string; target: string | null; achieved: string; percent: number | null };
}

export const basisWord = (b: string) => (b === 'GRAND_TOTAL' ? 'grand total, with GST' : 'taxable value, before GST');

/** A progress bar: green at target, amber past half, slate below. */
export function TargetBar({ percent, className }: { percent: number | null; className?: string }) {
  const p = percent ?? 0;
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-slate-100', className)} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full rounded-full', p >= 100 ? 'bg-green-500' : p >= 50 ? 'bg-amber-500' : 'bg-slate-400')} style={{ width: `${Math.min(100, p)}%` }} />
    </div>
  );
}

const key = (userId: string, type: 'Month' | 'Quarter', start: string) => `${userId}|${type}|${start}`;

/** Sales targets for the April–March year: each person's month and quarter targets against what they invoiced. */
export function TargetsPage() {
  const { hasSystem } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'quarter' ? 'quarter' : 'month';
  const fyParam = params.get('fy');
  const q = useQuery({
    queryKey: ['targets', fyParam ?? 'current'],
    queryFn: ({ signal }) => api<TargetBoard>(`/targets${fyParam ? `?fy=${fyParam}` : ''}`, { signal }),
  });
  const d = q.data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true });

  const original = useMemo(() => {
    const o: Record<string, string> = {};
    for (const u of d?.users ?? []) {
      for (const c of u.months) if (c.target !== null) o[key(u.user.id, 'Month', c.start)] = String(Number(c.target));
      for (const c of u.quarters) if (c.ownTarget && c.target !== null) o[key(u.user.id, 'Quarter', c.start)] = String(Number(c.target));
    }
    return o;
  }, [d]);

  const save = useMutation({
    mutationFn: () => {
      const keys = new Set([...Object.keys(original), ...Object.keys(draft)]);
      const targets = [...keys].filter((k) => k in draft && (draft[k] ?? '') !== (original[k] ?? '')).map((k) => {
        const [userId, periodType, periodStart] = k.split('|') as [string, 'Month' | 'Quarter', string];
        const v = (draft[k] ?? '').trim();
        return { userId, periodType, periodStart, amount: v ? v : null };
      });
      if (!targets.length) return Promise.resolve({ saved: 0 });
      return api<{ saved: number }>('/targets', { method: 'PUT', body: { targets } });
    },
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['targets'] });
      toast(r.saved ? `${r.saved} target${r.saved === 1 ? '' : 's'} saved` : 'Nothing changed');
      setEditing(false); setDraft({});
    },
  });
  const basis = useMutation({
    mutationFn: (b: string) => api('/targets/settings', { method: 'PATCH', body: { basis: b } }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['targets'] }); toast('Targets now measure the new basis'); },
  });

  const fy = d?.fy ?? Number(fyParam ?? 0);
  const periods = d ? (view === 'month' ? d.months : d.quarters) : [];
  const type = view === 'month' ? 'Month' : 'Quarter';
  return (
    <div className="mx-auto max-w-[1600px] p-4 sm:p-6">
      <PageHeader icon={<Trophy />} title="Sales targets"
        description={d ? `${d.label}. Achieved is what each person invoiced (issued and paid tax invoices they own), on ${basisWord(d.basis)}.` : undefined}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {d && (
              <Select aria-label="Financial year" className="w-36" value={fy} onChange={(e) => set('fy', e.target.value)}>
                {[fy - 2, fy - 1, fy, fy + 1].map((y) => <option key={y} value={y}>FY {y}-{String((y + 1) % 100).padStart(2, '0')}</option>)}
              </Select>
            )}
            <Select aria-label="View" className="w-32" value={view} onChange={(e) => set('view', e.target.value)}>
              <option value="month">Monthly</option>
              <option value="quarter">Quarterly</option>
            </Select>
            {d && hasSystem('settings.manage') && (
              <Select aria-label="Measure on" className="w-44" value={d.basis} disabled={basis.isPending} onChange={(e) => basis.mutate(e.target.value)}>
                <option value="TAXABLE">On taxable value</option>
                <option value="GRAND_TOTAL">On grand total</option>
              </Select>
            )}
            {d?.canManage && !editing && <Button onClick={() => { setDraft({ ...original }); setEditing(true); }}><Pencil className="size-4" /> Set targets</Button>}
            {editing && (
              <>
                <Button variant="outline" onClick={() => { setEditing(false); setDraft({}); }}>Cancel</Button>
                <Button loading={save.isPending} onClick={() => save.mutate()}>Save targets</Button>
              </>
            )}
          </div>
        )} />
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : (
        <>
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Card className="px-4 py-3"><p className="text-xs text-slate-500">Year target</p><p className="text-lg font-semibold tabular-nums text-slate-900">{inr(d.totals.target)}</p></Card>
            <Card className="px-4 py-3"><p className="text-xs text-slate-500">Achieved</p><p className="text-lg font-semibold tabular-nums text-slate-900">{inr(d.totals.achieved)}</p></Card>
            <Card className="px-4 py-3">
              <p className="text-xs text-slate-500">Progress</p>
              <p className="text-lg font-semibold tabular-nums text-slate-900">{d.totals.percent === null ? '—' : `${d.totals.percent}%`}</p>
              <TargetBar percent={d.totals.percent} className="mt-1" />
            </Card>
          </div>
          <ErrorAlert error={save.error ?? basis.error} className="mb-3" />
          <Card className="overflow-x-auto">
            {!d.users.length ? <EmptyState icon={<Trophy />} title="No one to show" /> : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="sticky left-0 z-10 bg-slate-50 px-4 py-2.5 text-left font-medium">Person</th>
                    {periods.map((p) => {
                      const current = p.start <= d.today && (view === 'month' ? d.today.slice(0, 7) === p.start.slice(0, 7) : true);
                      return <th key={p.start} className={cn('min-w-32 px-3 py-2.5 text-right font-medium', current && view === 'month' && 'text-brand-700')}>{p.label}</th>;
                    })}
                    <th className="min-w-36 px-4 py-2.5 text-right font-medium">Year</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {d.users.map((u) => (
                    <tr key={u.user.id} className="align-top">
                      <td className="sticky left-0 z-10 bg-white px-4 py-2.5">
                        <p className="font-medium text-slate-900">{u.user.name}</p>
                        {u.user.role && <p className="text-xs text-slate-500">{u.user.role}</p>}
                      </td>
                      {(view === 'month' ? u.months : u.quarters).map((c) => {
                        const k = key(u.user.id, type, c.start);
                        return (
                          <td key={c.start} className="px-3 py-2.5 text-right">
                            {editing ? (
                              <Fragment>
                                <Input aria-label={`${u.user.name} target ${c.label}`} inputMode="decimal" className="h-8 text-right text-xs"
                                  placeholder={view === 'quarter' && !c.ownTarget && c.target ? `${Number(c.target)} (months)` : 'No target'}
                                  value={draft[k] ?? ''} onChange={(e) => setDraft((s) => ({ ...s, [k]: e.target.value.replace(/[^\d.]/g, '') }))} />
                                <p className="mt-1 text-[11px] text-slate-500">Done {inrCompact(c.achieved)}</p>
                              </Fragment>
                            ) : (
                              <Fragment>
                                <p className="tabular-nums text-slate-900">{inrCompact(c.achieved)}</p>
                                <p className="text-[11px] text-slate-500">
                                  {c.target === null ? 'No target' : `of ${inrCompact(c.target)}${view === 'quarter' && !c.ownTarget ? ' (months)' : ''}`}
                                  {c.percent !== null && <span className="ml-1 font-medium text-slate-700">{c.percent}%</span>}
                                </p>
                                {c.target !== null && <TargetBar percent={c.percent} className="mt-1" />}
                              </Fragment>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-4 py-2.5 text-right">
                        <p className="font-medium tabular-nums text-slate-900">{inrCompact(u.year.achieved)}</p>
                        <p className="text-[11px] text-slate-500">{u.year.target === null ? 'No target' : `of ${inrCompact(u.year.target)}`}{u.year.percent !== null && <span className="ml-1 font-medium text-slate-700">{u.year.percent}%</span>}</p>
                        {u.year.target !== null && <TargetBar percent={u.year.percent} className="mt-1" />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {editing && view === 'quarter' && (
            <p className="mt-2 text-xs text-slate-500">A quarter with no target of its own uses the sum of its month targets. Clear a box to remove that target.</p>
          )}
        </>
      )}
    </div>
  );
}
