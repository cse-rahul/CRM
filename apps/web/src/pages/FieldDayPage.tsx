import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, LogIn, LogOut, MapPin, Navigation, Plus, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Notice, PageHeader, PageSkeleton, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCalendarDate, formatDateTime } from '@/lib/format';
import { currentFix, osmLink } from '@/lib/geo';

export interface Visit {
  id: string; title: string; startsAt: string; status: string; visitPurpose: string | null; outcome: string | null; nextAction: string | null; followUpDate: string | null;
  checkInAt: string | null; checkInLat: number | null; checkInLng: number | null; checkInAccuracy: number | null; checkInDistance: number | null; onSite: boolean | null;
  checkOutAt: string | null; account: { id: string; name: string; hasLocation: boolean } | null;
  contact: { id: string; firstName: string | null; lastName: string } | null;
}
export interface FieldDay {
  id: string; day: string; startFrom: string; vehicle: string; startAt: string; startLat: number; startLng: number; endAt: string | null;
  legs: { from: string; to: string; km: number; source: 'ROAD' | 'ESTIMATE' }[]; routeKm: string | null; routeSource: 'ROAD' | 'ESTIMATE' | null;
  manualKm: string | null; manualReason: string | null; notes: string | null; claimId: string | null; km: string | null;
}
interface Today { today: string; consent: boolean; geofenceMeters: number; day: FieldDay | null; visits: Visit[] }

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

export function OnSiteBadge({ v, fence }: { v: Pick<Visit, 'onSite' | 'checkInDistance' | 'checkInAt'>; fence?: number }) {
  if (!v.checkInAt) return null;
  if (v.onSite === true) return <Badge tone="green">On site{v.checkInDistance ? ` · ${v.checkInDistance} m` : ''}</Badge>;
  if (v.onSite === false) return <Badge tone="amber" title={fence ? `More than ${fence} m from the customer's saved location` : undefined}>Away · {v.checkInDistance ? (v.checkInDistance >= 1000 ? `${(v.checkInDistance / 1000).toFixed(1)} km` : `${v.checkInDistance} m`) : ''}</Badge>;
  return <Badge tone="slate">No customer location</Badge>;
}

/**
 * The day in the field, on the phone: start the day, check in and out of each visit at the customer, end the day.
 * Location is read only when a button is pressed.
 */
export function FieldDayPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['field', 'today'], queryFn: ({ signal }) => api<Today>('/field/today', { signal }) });
  const [startFrom, setStartFrom] = useState('Office');
  const [vehicle, setVehicle] = useState('Two-wheeler');
  const [saveLoc, setSaveLoc] = useState<Record<string, boolean>>({});
  const [checkingOut, setCheckingOut] = useState<Visit | null>(null);
  const [out, setOut] = useState({ outcome: '', nextAction: '', followUpDate: '' });
  const [ending, setEnding] = useState(false);
  const [end, setEnd] = useState({ manualKm: '', manualReason: '', notes: '' });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['field'] });
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : 'Something went wrong', 'error');

  const consent = useMutation({ mutationFn: () => api('/field/consent', { method: 'POST', body: { agree: true } }), onSuccess: refresh });
  const start = useMutation({
    mutationFn: async () => api('/field/day/start', { method: 'POST', body: { startFrom, vehicle, ...(await currentFix()) } }),
    onSuccess: async () => { await refresh(); toast('Day started'); }, onError: fail,
  });
  const checkIn = useMutation({
    mutationFn: async (v: Visit) => api<Visit>(`/meetings/${v.id}/check-in`, { method: 'POST', body: { ...(await currentFix()), saveCustomerLocation: !!saveLoc[v.id] } }),
    onSuccess: async (v) => { await refresh(); toast(v.onSite === false ? 'Checked in, away from the customer\'s location' : 'Checked in'); }, onError: fail,
  });
  const checkOut = useMutation({
    mutationFn: async (v: Visit) => api<Visit>(`/meetings/${v.id}/check-out`, {
      method: 'POST', body: { ...(await currentFix()), outcome: out.outcome.trim() || null, nextAction: out.nextAction.trim() || null, followUpDate: out.followUpDate || null },
    }),
    onSuccess: async () => { await refresh(); setCheckingOut(null); toast('Checked out'); },
  });
  const endDay = useMutation({
    mutationFn: async () => api<FieldDay>('/field/day/end', {
      method: 'POST', body: { ...(await currentFix()), manualKm: end.manualKm || null, manualReason: end.manualReason.trim() || null, notes: end.notes.trim() || null },
    }),
    onSuccess: async (d) => { await refresh(); setEnding(false); toast(`Day ended · ${d.km ?? '0'} km`); },
  });

  const d = q.data;
  const busy = start.isPending || checkIn.isPending;
  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <PageHeader icon={<MapPin />} title="My day" description={d ? formatCalendarDate(d.today) : undefined}
        actions={<Link to="/meetings/new"><Button variant="outline"><Plus className="size-4" /> Plan a visit</Button></Link>} />
      {q.isPending ? <PageSkeleton /> : q.error ? <ErrorAlert error={q.error} /> : !d ? null : !d.consent ? (
        <Card>
          <CardHeader title="Share your location for field visits" icon={<ShieldAlert />} />
          <div className="space-y-3 px-5 pb-5 text-sm text-slate-700">
            <p>To record your daily sales report, the app reads your phone&apos;s location only when you press <strong>Start day</strong>, <strong>Check in</strong>, <strong>Check out</strong> or <strong>End day</strong>. It never tracks you in the background.</p>
            <p>The location, its accuracy and the time are saved with the visit and your day, to show on-site visits and to work out the kilometres for conveyance. Your manager and administrators can see them. You can withdraw consent at any time; past visits keep what was recorded.</p>
            <Button loading={consent.isPending} onClick={() => consent.mutate()}>I agree</Button>
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          {!d.day ? (
            <Card>
              <CardHeader title="Start your day" icon={<Navigation />} description="Your location now is where today's kilometres start" />
              <div className="grid grid-cols-1 gap-3 px-5 pb-5 sm:grid-cols-3">
                <Field label="Starting from">{(p) => <Select {...p} value={startFrom} onChange={(e) => setStartFrom(e.target.value)}>{['Office', 'Home', 'Other'].map((x) => <option key={x}>{x}</option>)}</Select>}</Field>
                <Field label="Vehicle">{(p) => <Select {...p} value={vehicle} onChange={(e) => setVehicle(e.target.value)}>{['Two-wheeler', 'Four-wheeler', 'Public transport', 'Company vehicle'].map((x) => <option key={x}>{x}</option>)}</Select>}</Field>
                <div className="flex items-end"><Button className="w-full" loading={start.isPending} onClick={() => start.mutate()}><Navigation className="size-4" /> Start day</Button></div>
              </div>
            </Card>
          ) : (
            <Card className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium text-slate-900">Started {time(d.day.startAt)} from {d.day.startFrom.toLowerCase()} · {d.day.vehicle}</p>
                  {d.day.endAt
                    ? <p className="text-slate-600">Ended {time(d.day.endAt)} · <strong>{d.day.km ?? '0'} km</strong>{d.day.manualKm ? ` (entered; route ${d.day.routeKm} km)` : d.day.routeSource === 'ESTIMATE' ? ' (estimated)' : ' by road'}</p>
                    : <p className="text-slate-500">Check in at each customer; end the day when you are done.</p>}
                </div>
                {!d.day.endAt && <Button variant="outline" onClick={() => { endDay.reset(); setEnding(true); }}><LogOut className="size-4" /> End day</Button>}
              </div>
              {d.day.legs.length > 0 && (
                <ol className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">
                  {d.day.legs.map((l, i) => <li key={i}>{l.from} → {l.to}: <span className="tabular-nums">{l.km} km</span>{l.source === 'ESTIMATE' && ' (est.)'}</li>)}
                </ol>
              )}
            </Card>
          )}

          <Card>
            <CardHeader title="Today's visits" icon={<MapPin />} description={`On site means within ${d.geofenceMeters} m of the customer's saved location`} />
            <ul className="divide-y divide-slate-100">
              {d.visits.map((v) => (
                <li key={v.id} className="px-5 py-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link to={`/meetings/${v.id}`} className="font-medium text-slate-900 hover:underline">{v.account?.name ?? v.title}</Link>
                      <p className="text-xs text-slate-500">{time(v.startsAt)} · {v.visitPurpose ?? v.title}</p>
                      {v.checkInAt && (
                        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                          In {time(v.checkInAt)}{v.checkOutAt ? ` · out ${time(v.checkOutAt)}` : ''}
                          <OnSiteBadge v={v} fence={d.geofenceMeters} />
                          {v.checkInLat !== null && v.checkInLng !== null && <a className="text-brand-700 hover:underline" href={osmLink(v.checkInLat, v.checkInLng)} target="_blank" rel="noreferrer">Map</a>}
                        </p>
                      )}
                      {v.outcome && <p className="mt-1 text-xs text-slate-600">{v.outcome}</p>}
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      {!v.checkInAt && d.day && !d.day.endAt && (
                        <>
                          <Button size="sm" disabled={busy} loading={checkIn.isPending && checkIn.variables?.id === v.id} onClick={() => checkIn.mutate(v)}><LogIn className="size-3.5" /> Check in</Button>
                          {v.account && !v.account.hasLocation && (
                            <Checkbox label="Save as customer location" checked={!!saveLoc[v.id]} onChange={(e) => setSaveLoc((s) => ({ ...s, [v.id]: e.target.checked }))} />
                          )}
                        </>
                      )}
                      {v.checkInAt && !v.checkOutAt && (
                        <Button size="sm" variant="outline" onClick={() => { checkOut.reset(); setOut({ outcome: v.outcome ?? '', nextAction: v.nextAction ?? '', followUpDate: v.followUpDate ?? '' }); setCheckingOut(v); }}>
                          <LogOut className="size-3.5" /> Check out
                        </Button>
                      )}
                      {v.checkOutAt && <CheckCircle2 className="size-5 text-green-600" aria-label="Done" />}
                    </div>
                  </div>
                </li>
              ))}
              {!d.visits.length && <li className="px-5 py-4 text-sm text-slate-500">No field visits today. Plan one as a meeting of type Field visit.</li>}
            </ul>
          </Card>
          {!d.day && d.visits.length > 0 && <Notice tone="amber">Start your day to check in to visits.</Notice>}
        </div>
      )}

      <Dialog open={!!checkingOut} onClose={() => setCheckingOut(null)} title={`Check out · ${checkingOut?.account?.name ?? checkingOut?.title ?? ''}`}
        footer={<><Button variant="outline" onClick={() => setCheckingOut(null)}>Cancel</Button><Button loading={checkOut.isPending} onClick={() => checkingOut && checkOut.mutate(checkingOut)}>Check out</Button></>}>
        <div className="space-y-4 px-5 py-4">
          <Field label="Outcome">{(p) => <Textarea {...p} rows={3} value={out.outcome} onChange={(e) => setOut({ ...out, outcome: e.target.value })} placeholder="What was discussed and agreed" />}</Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Next action">{(p) => <Input {...p} value={out.nextAction} onChange={(e) => setOut({ ...out, nextAction: e.target.value })} />}</Field>
            <Field label="Follow-up date">{(p) => <Input {...p} type="date" value={out.followUpDate} onChange={(e) => setOut({ ...out, followUpDate: e.target.value })} />}</Field>
          </div>
          <ErrorAlert error={checkOut.error} />
        </div>
      </Dialog>

      <Dialog open={ending} onClose={() => setEnding(false)} title="End your day"
        footer={<><Button variant="outline" onClick={() => setEnding(false)}>Cancel</Button><Button loading={endDay.isPending} disabled={!!end.manualKm && !end.manualReason.trim()} onClick={() => endDay.mutate()}>End day</Button></>}>
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600">Kilometres are worked out by road from your start, through each check-in, to where you are now. Enter your own only if they differ (an odometer reading, a detour).</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Kilometres (optional)">{(p) => <Input {...p} inputMode="decimal" value={end.manualKm} onChange={(e) => setEnd({ ...end, manualKm: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
            <Field label="Why different" required={!!end.manualKm}>{(p) => <Input {...p} value={end.manualReason} onChange={(e) => setEnd({ ...end, manualReason: e.target.value })} />}</Field>
          </div>
          <Field label="Notes">{(p) => <Textarea {...p} rows={2} value={end.notes} onChange={(e) => setEnd({ ...end, notes: e.target.value })} />}</Field>
          <ErrorAlert error={endDay.error} />
        </div>
      </Dialog>
      {d?.day?.endAt && <p className="mt-3 text-center text-xs text-slate-400">Day ended at {formatDateTime(d.day.endAt)}</p>}
    </div>
  );
}
