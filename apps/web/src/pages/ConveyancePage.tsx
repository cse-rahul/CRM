import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bike, Check, IndianRupee, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Dialog, EmptyState, ErrorAlert, Field, Input, PageHeader, PageSkeleton, Tabs, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCalendarDate, formatDateTime, inr } from '@/lib/format';

export const VEHICLES = ['Two-wheeler', 'Four-wheeler', 'Public transport', 'Company vehicle'] as const;
export interface ClaimLine { fieldDayId: string; day: string; vehicle: string; km: string; rate: string; amount: string; manual: boolean; manualReason: string | null }
export interface Claim {
  id: string; user: { id: string; name: string; role: string | null }; from: string; to: string;
  status: 'Submitted' | 'Approved' | 'Rejected' | 'Paid'; lines: ClaimLine[]; totalKm: string; amount: string; notes: string | null; submittedAt: string;
  decidedBy: { id: string; name: string } | null; decidedAt: string | null; decisionNote: string | null;
  paidBy: { id: string; name: string } | null; paidAt: string | null; paymentReference: string | null;
  canDecide: boolean; canPay: boolean; canWithdraw: boolean;
}
export interface Mine {
  from: string; to: string; rates: Record<string, string>; canSetRates: boolean; isAdmin: boolean;
  unclaimed: { lines: ClaimLine[]; totalKm: string; amount: string }; claims: Claim[];
}

const TONE = { Submitted: 'amber', Approved: 'sky', Rejected: 'red', Paid: 'green' } as const;
const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const fail = (toast: ReturnType<typeof useToast>) => (e: unknown) => toast(e instanceof Error ? e.message : 'Something went wrong', 'error');

/** Conveyance for field days: claim the kilometres of ended days, and approve or pay the team's claims. */
export function ConveyancePage() {
  const [tab, setTab] = useState<'mine' | 'team'>('mine');
  const [from, setFrom] = useState(() => `${istToday().slice(0, 7)}-01`);
  const [to, setTo] = useState(istToday);
  const mine = useQuery({ queryKey: ['conveyance', 'mine', from, to], queryFn: ({ signal }) => api<Mine>(`/conveyance?from=${from}&to=${to}`, { signal }) });
  const team = useQuery({ queryKey: ['conveyance', 'team'], queryFn: ({ signal }) => api<{ claims: Claim[] }>('/conveyance/claims', { signal }) });
  const pending = team.data?.claims.filter((c) => c.canDecide || c.canPay).length ?? 0;
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader icon={<Bike />} title="Conveyance" description="Kilometres of your field days at the rate for the vehicle, claimed for a period and approved by your manager." />
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ id: 'mine', label: 'My claims' }, { id: 'team', label: 'Team claims', count: pending || undefined }]} />
      {tab === 'mine'
        ? (mine.isPending ? <PageSkeleton /> : mine.error ? <ErrorAlert error={mine.error} /> : <MyClaims d={mine.data} from={from} to={to} setFrom={setFrom} setTo={setTo} />)
        : (team.isPending ? <PageSkeleton /> : team.error ? <ErrorAlert error={team.error} /> : <ClaimList claims={team.data.claims} showWho empty="No claims from your team" />)}
      {tab === 'mine' && mine.data?.canSetRates && <Rates rates={mine.data.rates} />}
    </div>
  );
}

function MyClaims({ d, from, to, setFrom, setTo }: { d: Mine; from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [notes, setNotes] = useState('');
  const submit = useMutation({
    mutationFn: () => api<Claim>('/conveyance/claims', { method: 'POST', body: { from, to, notes: notes.trim() || null } }),
    onSuccess: async (c) => { setNotes(''); await queryClient.invalidateQueries({ queryKey: ['conveyance'] }); toast(`Claim of ${inr(c.amount)} submitted`); },
    onError: fail(toast),
  });
  const u = d.unclaimed;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Days to claim" icon={<IndianRupee />} description="Ended field days in the period that are not on a claim yet"
          actions={(
            <div className="flex flex-wrap gap-2">
              <Input aria-label="From" type="date" className="w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
              <Input aria-label="To" type="date" className="w-40" value={to} min={from} max={istToday()} onChange={(e) => setTo(e.target.value)} />
            </div>
          )} />
        {!u.lines.length ? <p className="px-5 pb-5 text-sm text-slate-500">Nothing to claim in this period. End your field day on the My day page first.</p> : (
          <>
            <Lines lines={u.lines} />
            <div className="flex flex-wrap items-end justify-between gap-3 border-t border-slate-100 px-5 py-4">
              <Field label="Notes (optional)" className="min-w-64 flex-1">{(p) => <Input {...p} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
              <div className="text-right">
                <p className="text-xs text-slate-500">{u.totalKm} km</p>
                <p className="text-lg font-semibold text-slate-900 tabular-nums">{inr(u.amount)}</p>
              </div>
              <Button loading={submit.isPending} onClick={() => submit.mutate()}>Submit claim</Button>
            </div>
          </>
        )}
      </Card>
      <ClaimList claims={d.claims} empty="You have not made a claim yet" />
    </div>
  );
}

function Lines({ lines }: { lines: ClaimLine[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th className="px-5 py-2 font-medium">Day</th>
            <th className="px-5 py-2 font-medium">Vehicle</th>
            <th className="px-5 py-2 text-right font-medium">Km</th>
            <th className="px-5 py-2 text-right font-medium">Rate</th>
            <th className="px-5 py-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map((l) => (
            <tr key={l.fieldDayId}>
              <td className="px-5 py-2">{formatCalendarDate(l.day)}</td>
              <td className="px-5 py-2 text-slate-700">{l.vehicle}</td>
              <td className="px-5 py-2 text-right tabular-nums" title={l.manual ? `Entered: ${l.manualReason ?? ''}` : 'By route'}>{l.km}{l.manual && <span className="ml-1 text-xs text-slate-400">entered</span>}</td>
              <td className="px-5 py-2 text-right tabular-nums text-slate-600">₹{l.rate}/km</td>
              <td className="px-5 py-2 text-right tabular-nums">{inr(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ClaimList({ claims, showWho, empty }: { claims: Claim[]; showWho?: boolean; empty: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [acting, setActing] = useState<{ claim: Claim; kind: 'approve' | 'reject' | 'pay' } | null>(null);
  const [text, setText] = useState('');
  const done = async (msg: string) => { setActing(null); setText(''); await queryClient.invalidateQueries({ queryKey: ['conveyance'] }); toast(msg); };
  const act = useMutation({
    mutationFn: ({ claim, kind }: { claim: Claim; kind: 'approve' | 'reject' | 'pay' }) =>
      api<Claim>(`/conveyance/claims/${claim.id}/${kind}`, { method: 'POST', body: kind === 'pay' ? { reference: text.trim() || null } : { note: text.trim() || null } }),
    onSuccess: (c) => done(`Claim ${c.status.toLowerCase()}`),
  });
  const withdraw = useMutation({
    mutationFn: (c: Claim) => api(`/conveyance/claims/${c.id}`, { method: 'DELETE' }),
    onSuccess: () => done('Claim withdrawn'), onError: fail(toast),
  });
  if (!claims.length) return <Card><EmptyState icon={<IndianRupee />} title={empty} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-slate-100">
        {claims.map((c) => (
          <li key={c.id} className="px-5 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button type="button" className="min-w-0 text-left" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                <p className="font-medium text-slate-900">{showWho && `${c.user.name} · `}{formatCalendarDate(c.from)}{c.to !== c.from && ` – ${formatCalendarDate(c.to)}`}</p>
                <p className="text-xs text-slate-500">
                  {c.lines.length} day{c.lines.length === 1 ? '' : 's'} · {c.totalKm} km · submitted {formatDateTime(c.submittedAt)}
                  {c.decidedBy && ` · ${c.status === 'Rejected' ? 'rejected' : 'approved'} by ${c.decidedBy.name}`}
                  {c.paidAt && ` · paid ${formatDateTime(c.paidAt)}${c.paymentReference ? ` (${c.paymentReference})` : ''}`}
                </p>
                {c.decisionNote && <p className="mt-0.5 text-xs text-slate-600">“{c.decisionNote}”</p>}
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold tabular-nums text-slate-900">{inr(c.amount)}</span>
                <Badge tone={TONE[c.status]}>{c.status}</Badge>
                {c.canDecide && (
                  <>
                    <Button size="sm" onClick={() => { act.reset(); setText(''); setActing({ claim: c, kind: 'approve' }); }}><Check className="size-3.5" /> Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => { act.reset(); setText(''); setActing({ claim: c, kind: 'reject' }); }}><X className="size-3.5" /> Reject</Button>
                  </>
                )}
                {c.canPay && <Button size="sm" onClick={() => { act.reset(); setText(''); setActing({ claim: c, kind: 'pay' }); }}><IndianRupee className="size-3.5" /> Mark paid</Button>}
                {c.canWithdraw && <Button size="sm" variant="outline" loading={withdraw.isPending && withdraw.variables?.id === c.id} onClick={() => withdraw.mutate(c)}><Undo2 className="size-3.5" /> Withdraw</Button>}
              </div>
            </div>
            {open === c.id && (
              <div className="mt-3 rounded-lg border border-slate-100">
                <Lines lines={c.lines} />
                {c.notes && <p className="border-t border-slate-100 px-5 py-2 text-xs text-slate-600">Notes: {c.notes}</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Dialog open={!!acting} onClose={() => setActing(null)}
        title={acting ? `${acting.kind === 'approve' ? 'Approve' : acting.kind === 'reject' ? 'Reject' : 'Mark paid'} · ${acting.claim.user.name} · ${inr(acting.claim.amount)}` : ''}
        footer={(
          <>
            <Button variant="outline" onClick={() => setActing(null)}>Cancel</Button>
            <Button loading={act.isPending} disabled={acting?.kind === 'reject' && !text.trim()} onClick={() => acting && act.mutate(acting)}>
              {acting?.kind === 'approve' ? 'Approve' : acting?.kind === 'reject' ? 'Reject' : 'Mark paid'}
            </Button>
          </>
        )}>
        <div className="space-y-3 px-5 py-4">
          {acting?.kind === 'pay'
            ? <Field label="Payment reference (optional)">{(p) => <Input {...p} value={text} onChange={(e) => setText(e.target.value)} placeholder="NEFT / UTR or voucher number" />}</Field>
            : <Field label={acting?.kind === 'reject' ? 'Reason' : 'Note (optional)'} required={acting?.kind === 'reject'}>{(p) => <Textarea {...p} rows={3} value={text} onChange={(e) => setText(e.target.value)} />}</Field>}
          <ErrorAlert error={act.error} />
        </div>
      </Dialog>
    </Card>
  );
}

function Rates({ rates }: { rates: Record<string, string> }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState(rates);
  const save = useMutation({
    mutationFn: () => api('/conveyance/rates', { method: 'PATCH', body: { rates: Object.fromEntries(VEHICLES.map((v) => [v, draft[v] || '0'])) } }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['conveyance'] }); toast('Rates saved'); },
  });
  const changed = VEHICLES.some((v) => Number(draft[v] || 0) !== Number(rates[v] || 0));
  return (
    <Card className="mt-4">
      <CardHeader title="Rates per kilometre" icon={<IndianRupee />} description="Used for claims made from now on; claims already made keep their rate" />
      <div className="grid grid-cols-2 gap-3 px-5 pb-5 sm:grid-cols-4">
        {VEHICLES.map((v) => (
          <Field key={v} label={`${v} (₹/km)`}>{(p) => <Input {...p} inputMode="decimal" value={draft[v] ?? ''} onChange={(e) => setDraft({ ...draft, [v]: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
        ))}
      </div>
      <div className="flex items-center justify-end gap-3 border-t border-slate-100 px-5 py-3">
        <ErrorAlert error={save.error} />
        <Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save rates</Button>
      </div>
    </Card>
  );
}
