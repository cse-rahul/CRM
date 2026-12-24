import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, FileDown, History, Plus, RefreshCw, Repeat, UserPlus } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LookupInput } from '@/components/records/LookupInput';
import { CloudTenantSelect } from '@/components/records/cloudTenants';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Checkbox, Dialog, ErrorAlert, Field, Input, Notice, Select, Spinner } from '@/components/ui';
import { api, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCalendarDate, formatDateTime, inr } from '@/lib/format';
import { cycleWord, isTerm, termsFor, TERMS, type PriceBook, type Term } from '@/lib/billing';
import type { RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

// ───────────── Shapes ─────────────

export interface SubscriptionChange {
  id: string; type: 'NEW' | 'ADD_SEATS' | 'RENEWAL' | 'REVERSAL'; seatsDelta: number; seatsAfter: number | null; effectiveDate: string; endDateAfter: string | null;
  prorationDays: number | null; cycleDays: number | null; amount: string; dealId: string | null; invoiceId: string | null; appliedAt: string | null; createdAt: string;
}
export interface Subscription {
  id: string; name: string; product: { id: string; name: string; licencePublisher?: string | null } | null; billingCycle: BillingCycle; unitPrice: string; discountPercent: string;
  seats: number; pendingSeats: number; startDate: string; endDate: string; status: 'ACTIVE' | 'EXPIRED' | 'CANCELLED'; changes: SubscriptionChange[];
  accountId?: string; version?: number; oemSubscriptionId?: string | null; microsoft?: boolean;
  cloudTenant?: { id: string; primaryDomain: string; name: string | null; directoryId: string | null } | null;
}
interface DealSubscriptions { won: boolean; kind: string; canUpsell: boolean; subscriptions: Subscription[] }
export interface Preview {
  seats: number; billingCycle: BillingCycle; listPrice: string; perUserPrice: string; effectiveDate: string; periodStart: string; periodEnd: string;
  endDate: string; remainingDays: number | null; cycleDays: number | null; description: string; discountPercent: string; priceSource?: 'CONTRACT' | 'PRICE_BOOK';
  subtotal: string; discount: string; taxable: string; cgst: string; sgst: string; igst: string; gst: string; total: string; taxMode: string | null;
  subscription: { id: string; name: string; seats: number; endDate: string; newSeats: number | null } | null;
}
interface Created { deal: RecordRow; quote: RecordRow | null; replayed: boolean }

const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
type BillingCycle = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL';
const CHANGE_LABEL: Record<SubscriptionChange['type'], string> = { NEW: 'Sold', ADD_SEATS: 'Users added', RENEWAL: 'Renewed', REVERSAL: 'Invoice cancelled' };
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useDealSubscriptions(dealId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['feature', 'deal-subscriptions', dealId],
    queryFn: ({ signal }) => api<DealSubscriptions>(`/deals/${dealId}/subscriptions`, { signal }),
    enabled,
  });
}

// ───────────── Deal page ─────────────

/** Buttons, banner and panels a deal gets from its subscriptions. */
export function useDealSubscriptionFeatures(row: RecordRow, enabled: boolean): { buttons: ReactNode[]; panels: ReactNode[]; banner?: ReactNode } {
  const { can } = useAuth();
  const data = useDealSubscriptions(row.id, enabled);
  const [open, setOpen] = useState<null | 'upsell' | 'cross'>(null);
  const buttons: ReactNode[] = [];
  const panels: ReactNode[] = [];
  if (!enabled) return { buttons, panels };
  const d = data.data;
  const canSell = can('DEAL', 'create') && can('QUOTE', 'create');
  if (d?.canUpsell && canSell) {
    buttons.push(<Button key="upsell" onClick={() => setOpen('upsell')}><UserPlus className="size-4" /> Add users</Button>);
    buttons.push(<Button key="cross" variant="outline" onClick={() => setOpen('cross')}><Plus className="size-4" /> Cross-sell</Button>);
  }
  if (data.isPending) panels.push(<Card key="subs"><div className="p-6 text-center"><Spinner /></div></Card>);
  else if (data.error) panels.push(<ErrorAlert key="subs" error={data.error} />);
  else if (d?.subscriptions.length) panels.push(<SubscriptionsPanel key="subs" items={d.subscriptions} canRenew={canSell} canEdit={can('INVOICE', 'edit')} endCustomerId={(row.endCustomerId as string | null) ?? null} />);

  const active = (d?.subscriptions ?? []).filter((s) => s.status === 'ACTIVE' && s.seats > 0);
  if (open === 'upsell') panels.push(<UpsellDialog key="d-up" dealId={row.id} subscriptions={active} onClose={() => setOpen(null)} />);
  if (open === 'cross') panels.push(<CrossSellDialog key="d-cross" dealId={row.id} subscriptions={active} onClose={() => setOpen(null)} />);

  const kind = String(row.kind ?? 'NEW');
  const parent = row.parentDeal as { id: string; name?: string } | null | undefined;
  // A won deal shows Add users and Cross-sell only once its subscription has started: say so instead of nothing.
  const waiting = d?.won && kind === 'NEW' && !d.subscriptions.length ? (
    <Notice tone="slate" icon={<CalendarClock />} title="No subscription yet">
      <strong>Add users</strong> and <strong>Cross-sell</strong> appear here once this deal&apos;s invoice is issued and its software or AMC licences start a subscription.
    </Notice>
  ) : undefined;
  const banner = kind !== 'NEW' && parent?.id ? (
    <Notice tone="brand" icon={<Repeat />} title={kind === 'UPSELL' ? 'Upsell: more users on a subscription' : kind === 'CROSS_SELL' ? 'Cross-sell' : 'Renewal'}>
      From <Link to={`/deals/${parent.id}`} className="font-medium underline">{parent.name ?? 'the parent deal'}</Link>. The parent deal is not changed; licences reach the subscription when this deal&apos;s invoice is issued.
    </Notice>
  ) : waiting;
  return { buttons, panels, banner };
}

/** Microsoft's subscription id and the tenant, typed in once Microsoft has provisioned the licences; another publisher's licence key or contract id. */
function OemDialog({ sub, endCustomerId, onClose }: { sub: Subscription | null; endCustomerId: string | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [oemId, setOemId] = useState('');
  const [tenant, setTenant] = useState<string | null>(null);
  useEffect(() => { if (sub) { setOemId(sub.oemSubscriptionId ?? ''); setTenant(sub.cloudTenant?.id ?? null); } }, [sub]);
  const save = useMutation({
    mutationFn: () => api<Subscription>(`/subscriptions/${sub!.id}/oem`, { method: 'PATCH', body: { oemSubscriptionId: oemId.trim() || null, ...(sub!.microsoft ? { cloudTenantId: tenant } : {}), version: sub!.version } }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['feature'] }); toast('Subscription saved'); onClose(); },
  });
  return (
    <Dialog open={!!sub} onClose={onClose} title={sub?.microsoft ? 'Microsoft subscription' : 'Licence details'}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="space-y-4 px-5 py-4">
        {sub?.microsoft ? (
          <>
            <p className="text-sm text-slate-600">{sub.name}. Copy the subscription id from Partner Center (or the customer&apos;s Microsoft 365 admin centre) once the licences are provisioned.</p>
            <Field label="Microsoft subscription id">{(p) => <Input {...p} className="font-mono text-xs" value={oemId} onChange={(e) => setOemId(e.target.value)} placeholder="3f2c9a8e-1b4d-4c5e-9f6a-7b8c9d0e1f2a" />}</Field>
            <Field label="Tenant">{(p) => <CloudTenantSelect control={p} value={tenant} onChange={setTenant} accountId={sub.accountId} endCustomerId={endCustomerId} />}</Field>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">{sub?.name}{sub?.product?.licencePublisher ? ` (${sub.product.licencePublisher})` : ''}. The licence key or contract id the publisher issued.</p>
            <Field label="Licence key / contract id">{(p) => <Input {...p} className="font-mono text-xs" value={oemId} onChange={(e) => setOemId(e.target.value)} />}</Field>
          </>
        )}
        <ErrorAlert error={save.error} />
      </div>
    </Dialog>
  );
}

function SubscriptionsPanel({ items, canRenew, canEdit, endCustomerId }: { items: Subscription[]; canRenew: boolean; canEdit?: boolean; endCustomerId?: string | null }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [oem, setOem] = useState<Subscription | null>(null);
  const renew = useMutation({
    mutationFn: (id: string) => api<Created>(`/subscriptions/${id}/renewal`, { method: 'POST', body: { requestKey: newKey() } }),
    onSuccess: (r) => { toast('Renewal deal and quote created'); if (r.quote) navigate(`/quotes/${String(r.quote.id)}`); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not create the renewal', 'error'),
  });
  return (
    <Card>
      <CardHeader title="Subscriptions" icon={<CalendarClock />} description="Licences this customer holds from this deal, and every change to them" />
      <ul className="divide-y divide-slate-100">
        {items.map((s) => (
          <li key={s.id} className="px-5 py-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                  {s.product ? <Link to={`/products/${s.product.id}`} className="hover:text-brand-700">{s.name}</Link> : s.name}
                  <Badge tone={s.status === 'ACTIVE' ? 'green' : s.status === 'EXPIRED' ? 'amber' : 'slate'}>{s.status.toLowerCase()}</Badge>
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {inr(s.unitPrice)} per user per {cycleWord(s.billingCycle)}{Number(s.discountPercent) ? ` · ${Number(s.discountPercent)}% off` : ''}
                  {' · '}{formatCalendarDate(s.startDate)} to {formatCalendarDate(s.endDate)}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
                  {s.microsoft && <span>Tenant {s.cloudTenant ? <strong className="font-medium text-slate-700">{s.cloudTenant.primaryDomain}</strong> : '—'}</span>}
                  <span>{s.microsoft ? 'Subscription id' : 'Licence key / contract id'} {s.oemSubscriptionId ? <span className="font-mono text-slate-700">{s.oemSubscriptionId}</span> : '—'}</span>
                  {canEdit && <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setOem(s)}>{s.oemSubscriptionId ? 'Edit' : s.microsoft ? 'Add Microsoft subscription id' : 'Add licence key / contract id'}</button>}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <p className="text-right">
                  <span className="text-xl font-semibold text-slate-900 tabular">{s.seats}</span> <span className="text-xs text-slate-500">users</span>
                  {s.pendingSeats > 0 && <span className="block text-xs text-amber-700">+{s.pendingSeats} awaiting payment</span>}
                </p>
                {canRenew && s.status !== 'CANCELLED' && (
                  <Button size="sm" variant="outline" loading={renew.isPending && renew.variables === s.id} onClick={() => renew.mutate(s.id)}>
                    <RefreshCw className="size-3.5" /> Renew
                  </Button>
                )}
              </div>
            </div>
            <SubscriptionHistory changes={s.changes} />
          </li>
        ))}
      </ul>
      <OemDialog sub={oem} endCustomerId={endCustomerId ?? null} onClose={() => setOem(null)} />
    </Card>
  );
}

export function SubscriptionHistory({ changes }: { changes: SubscriptionChange[] }) {
  if (!changes.length) return <p className="mt-3 text-xs text-slate-400">No changes yet.</p>;
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200/80">
      <table className="w-full text-xs">
        <caption className="sr-only">Subscription history</caption>
        <thead className="bg-slate-50 text-slate-500">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">Change</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">From</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Users</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Days</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Amount</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {changes.map((c) => (
            <tr key={c.id}>
              <td className="px-3 py-2 text-slate-800"><History className="mr-1.5 inline size-3.5 text-slate-400" aria-hidden />{CHANGE_LABEL[c.type]}{c.endDateAfter ? `, to ${formatCalendarDate(c.endDateAfter)}` : ''}</td>
              <td className="px-3 py-2 text-slate-600">{formatCalendarDate(c.effectiveDate)}</td>
              <td className="px-3 py-2 text-right text-slate-800 tabular">{c.seatsDelta >= 0 ? '+' : ''}{c.seatsDelta}{c.seatsAfter !== null && <span className="text-slate-400"> → {c.seatsAfter}</span>}</td>
              <td className="px-3 py-2 text-right text-slate-600 tabular">{c.prorationDays && c.cycleDays ? `${c.prorationDays}/${c.cycleDays}` : '—'}</td>
              <td className="px-3 py-2 text-right text-slate-800 tabular">{inr(c.amount)}</td>
              <td className="px-3 py-2">
                {c.appliedAt ? <Badge tone="green">Applied</Badge> : <Badge tone="amber">Awaiting payment</Badge>}
                {c.invoiceId && <Link to={`/invoices/${c.invoiceId}`} className="ml-2 text-brand-700 hover:underline">Invoice</Link>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The breakdown a preview returns: days, per-user price, GST and total. */
export function PreviewBreakdown({ p, kind }: { p: Preview; kind: 'upsell' | 'cross' }) {
  return (
    <div className="space-y-3 rounded-xl border border-brand-200/70 bg-brand-50/50 p-4 text-sm">
      <p className="text-xs font-semibold tracking-wide text-brand-700 uppercase">Pro-rata preview</p>
      <p className="text-slate-700">{p.description}</p>
      {p.priceSource === 'CONTRACT' && p.subscription && (
        <p className="text-xs text-slate-500">At the contracted rate: {inr(p.listPrice)} per user per {cycleWord(p.billingCycle)}, on the same billing term as the customer&apos;s invoice — not the price book.</p>
      )}
      {p.remainingDays && p.cycleDays ? (
        <p className="text-slate-600">
          {inr(p.listPrice)} per user per {cycleWord(p.billingCycle)} × {p.remainingDays}/{p.cycleDays} days = <strong className="text-slate-900">{inr(p.perUserPrice)}</strong> per user
          <span className="block text-xs text-slate-500">{formatCalendarDate(p.effectiveDate)} to {formatCalendarDate(p.periodEnd)}; later periods bill the new total until {formatCalendarDate(p.endDate)}.</span>
        </p>
      ) : (
        <p className="text-slate-600">{inr(p.perUserPrice)} per user per {cycleWord(p.billingCycle)}, {formatCalendarDate(p.effectiveDate)} to {formatCalendarDate(p.endDate)}</p>
      )}
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 border-t border-brand-200/60 pt-3 tabular">
        <dt className="text-slate-600">{p.seats} × {inr(p.perUserPrice)}</dt><dd className="text-right text-slate-900">{inr(p.subtotal)}</dd>
        {Number(p.discount) > 0 && <><dt className="text-slate-600">Discount ({Number(p.discountPercent)}%)</dt><dd className="text-right text-slate-900">−{inr(p.discount)}</dd></>}
        {Number(p.igst) > 0
          ? <><dt className="text-slate-600">IGST</dt><dd className="text-right text-slate-900">{inr(p.igst)}</dd></>
          : <><dt className="text-slate-600">CGST + SGST</dt><dd className="text-right text-slate-900">{inr(p.gst)}</dd></>}
        <dt className="font-semibold text-slate-900">Total</dt><dd className="text-right text-base font-semibold text-slate-900">{inr(p.total)}</dd>
      </dl>
      {kind === 'upsell' && p.subscription?.newSeats != null && (
        <p className="text-xs text-slate-600">{p.subscription.name}: {p.subscription.seats} → <strong>{p.subscription.newSeats}</strong> users once the invoice is issued.</p>
      )}
    </div>
  );
}

function useCreate(path: string, onClose: () => void) {
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const key = useMemo(newKey, []);
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Created>(path, { method: 'POST', body: { ...body, requestKey: key } }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      onClose();
      toast(r.replayed ? 'Opened the deal created a moment ago' : 'Deal and quote created');
      navigate(r.quote ? `/quotes/${String(r.quote.id)}` : `/deals/${String(r.deal.id)}`);
    },
  });
}

export function UpsellDialog({ dealId, subscriptions, onClose }: { dealId: string; subscriptions: Subscription[]; onClose: () => void }) {
  const [subscriptionId, setSubscriptionId] = useState(subscriptions[0]?.id ?? '');
  const [seats, setSeats] = useState('1');
  const [effectiveDate, setEffectiveDate] = useState(todayIst());
  const body = { subscriptionId, seats: Number(seats), effectiveDate };
  const ready = !!subscriptionId && /^\d+$/.test(seats) && Number(seats) >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate);
  const asked = useDebounced(JSON.stringify(body), 250);
  const preview = useQuery({
    queryKey: ['upsell-preview', dealId, asked],
    queryFn: ({ signal }) => api<Preview>(`/deals/${dealId}/upsell/preview`, { method: 'POST', body: JSON.parse(asked), signal }),
    enabled: ready,
    retry: false,
  });
  const create = useCreate(`/deals/${dealId}/upsell`, onClose);
  const sub = subscriptions.find((s) => s.id === subscriptionId);
  const stale = asked !== JSON.stringify(body);

  return (
    <Dialog open onClose={onClose} className="max-w-xl" title="Add users"
      description="Creates a new upsell deal and quote at today's price-book rate, co-terminous with the subscription. Existing users keep their price; the parent deal stays as it is."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button loading={create.isPending} disabled={!ready || !preview.data || stale || preview.isFetching} onClick={() => create.mutate(body)}>Create deal and quote</Button></>}>
      <div className="space-y-4 px-5 py-4">
        {subscriptions.length > 1 && (
          <Field label="Subscription">
            {(p) => (
              <Select {...p} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                {subscriptions.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.seats} users · ends {formatCalendarDate(s.endDate)}</option>)}
              </Select>
            )}
          </Field>
        )}
        {sub && (
          <p className="text-sm text-slate-600">
            {sub.name}: <strong className="text-slate-900">{sub.seats} users</strong>, {inr(sub.unitPrice)} per user per {cycleWord(sub.billingCycle)}, ends {formatCalendarDate(sub.endDate)}
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Users to add" required>
            {(p) => <Input {...p} inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))} />}
          </Field>
          <Field label="Effective date" required hint={sub ? `Up to ${formatCalendarDate(sub.endDate)}` : undefined}>
            {(p) => <Input {...p} type="date" value={effectiveDate} min={sub?.startDate} max={sub?.endDate} onChange={(e) => setEffectiveDate(e.target.value)} />}
          </Field>
        </div>
        {sub && preview.data && preview.data.priceSource === 'PRICE_BOOK' && (
          <Notice tone="amber">This subscription has no contracted rate, so new users are priced from the price book: {inr(preview.data.listPrice)} per user per {cycleWord(sub.billingCycle)}.</Notice>
        )}
        <PreviewArea ready={ready} loading={preview.isFetching && !preview.data} error={preview.error} data={preview.data} kind="upsell" dim={stale || preview.isFetching} />
        <ErrorAlert error={create.error} />
      </div>
    </Dialog>
  );
}

function PreviewArea({ ready, loading, error, data, kind, dim }: { ready: boolean; loading: boolean; error: unknown; data?: Preview; kind: 'upsell' | 'cross'; dim: boolean }) {
  if (!ready) return <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-sm text-slate-500">Enter the users and the date to see the price.</p>;
  if (error) return <ErrorAlert error={error} />;
  if (loading || !data) return <div className="rounded-xl border border-slate-200 p-6 text-center"><Spinner label="Working out the price" /></div>;
  return <div className={cn('transition-opacity', dim && 'opacity-60')} aria-busy={dim}><PreviewBreakdown p={data} kind={kind} /></div>;
}

function CrossSellDialog({ dealId, subscriptions, onClose }: { dealId: string; subscriptions: Subscription[]; onClose: () => void }) {
  const [productId, setProductId] = useState<string | null>(null);
  const [productName, setProductName] = useState('');
  const [billingTerm, setBillingTerm] = useState<Term>('Annual');
  const [terms, setTerms] = useState<Term[]>([...TERMS]);
  const [seats, setSeats] = useState('1');
  const [effectiveDate, setEffectiveDate] = useState(todayIst());
  const [align, setAlign] = useState(subscriptions.length > 0);
  const [alignTo, setAlignTo] = useState(subscriptions[0]?.id ?? '');
  const body = { productId, seats: Number(seats), billingTerm, effectiveDate, alignToSubscriptionId: align && alignTo ? alignTo : null };
  const ready = !!productId && /^\d+$/.test(seats) && Number(seats) >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate);
  const asked = useDebounced(JSON.stringify(body), 250);
  const preview = useQuery({
    queryKey: ['cross-sell-preview', dealId, asked],
    queryFn: ({ signal }) => api<Preview>(`/deals/${dealId}/cross-sell/preview`, { method: 'POST', body: JSON.parse(asked), signal }),
    enabled: ready,
    retry: false,
  });
  const create = useCreate(`/deals/${dealId}/cross-sell`, onClose);
  const stale = asked !== JSON.stringify(body);
  const parent = subscriptions.find((s) => s.id === alignTo);

  return (
    <Dialog open onClose={onClose} className="max-w-xl" title="Cross-sell"
      description="Creates a new cross-sell deal and quote for another subscription product, for the same account, contact and owner."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button loading={create.isPending} disabled={!ready || !preview.data || stale || preview.isFetching} onClick={() => create.mutate(body)}>Create deal and quote</Button></>}>
      <div className="space-y-4 px-5 py-4">
        <Field label="Product" required hint="A Software or AMC product; its price list gives the price.">
          {(p) => <LookupInput target="PRODUCT" path="products" id={p.id} value={productId} text={productName} placeholder="Find product"
            onChange={(id, o) => { setProductId(id); setProductName(o?.text ?? ''); const book = o?.row as PriceBook | undefined; const def = o?.row?.billingFrequency; setBillingTerm(isTerm(def) ? def : termsFor(book)[0]!); setTerms(termsFor(book)); }} />}
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Users" required>
            {(p) => <Input {...p} inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))} />}
          </Field>
          <Field label="Billing term">
            {(p) => <Select {...p} value={billingTerm} onChange={(e) => setBillingTerm(e.target.value as Term)}>{terms.map((t) => <option key={t}>{t}</option>)}</Select>}
          </Field>
          <Field label="Start date" required>
            {(p) => <Input {...p} type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />}
          </Field>
        </div>
        {subscriptions.length > 0 && (
          <div className="space-y-2 rounded-lg border border-slate-200 p-3">
            <Checkbox label="Align to the parent's end date" checked={align} onChange={(e) => setAlign(e.target.checked)} />
            {align && subscriptions.length > 1 && (
              <Select aria-label="Subscription to align with" value={alignTo} onChange={(e) => setAlignTo(e.target.value)}>
                {subscriptions.map((s) => <option key={s.id} value={s.id}>{s.name} · ends {formatCalendarDate(s.endDate)}</option>)}
              </Select>
            )}
            {align && parent && <p className="text-xs text-slate-500">Ends {formatCalendarDate(parent.endDate)} with {parent.name}, priced for the days left in the period.</p>}
          </div>
        )}
        <PreviewArea ready={ready} loading={preview.isFetching && !preview.data} error={preview.error} data={preview.data} kind="cross" dim={stale || preview.isFetching} />
        <ErrorAlert error={create.error} />
      </div>
    </Dialog>
  );
}

// ───────────── Quote versions ─────────────

interface QuoteVersion { id: string; revision: number; createdAt: string; grandTotal: string; lineCount: number }

export function QuoteVersionsPanel({ quote }: { quote: RecordRow }) {
  const { can } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const versions = useQuery({
    queryKey: ['feature', 'quote-versions', quote.id],
    queryFn: ({ signal }) => api<QuoteVersion[]>(`/quotes/${quote.id}/versions`, { signal }),
  });
  const save = useMutation({
    mutationFn: () => api<{ revision: number }>(`/quotes/${quote.id}/versions`, { method: 'POST' }),
    onSuccess: async (v) => {
      await queryClient.invalidateQueries({ queryKey: ['feature', 'quote-versions', quote.id] });
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      toast(`Version ${v.revision} saved`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not save the version', 'error'),
  });
  const [downloading, setDownloading] = useState<number | null>(null);
  const download = async (rev: number) => {
    setDownloading(rev);
    try {
      await downloadFile(`/quotes/${quote.id}/versions/${rev}/pdf`, `${String(quote.number ?? 'quote')}-v${rev}.pdf`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not download the PDF', 'error');
    } finally {
      setDownloading(null);
    }
  };
  return (
    <Card>
      <CardHeader title="Versions" icon={<FileDown />} description="Each version keeps the quote and its PDF exactly as sent"
        actions={can('QUOTE', 'edit') ? <Button size="sm" variant="outline" loading={save.isPending} onClick={() => save.mutate()}><Plus className="size-3.5" /> Save version</Button> : undefined} />
      {versions.isPending ? <div className="p-6 text-center"><Spinner /></div> : versions.error ? <ErrorAlert error={versions.error} className="m-4" /> : !versions.data?.length ? (
        <p className="px-5 pb-4 text-sm text-slate-500">No versions yet. Save one to keep a PDF of the quote as it is now.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {versions.data.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
              <span className="font-medium text-slate-900">Version {v.revision}</span>
              <span className="text-xs text-slate-500">{formatDateTime(v.createdAt)} · {v.lineCount} line{v.lineCount === 1 ? '' : 's'} · {inr(v.grandTotal)}</span>
              <Button size="sm" variant="ghost" loading={downloading === v.revision} onClick={() => download(v.revision)}><FileDown className="size-3.5" /> PDF</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────── Invoices ─────────────

export function ConfirmPaymentButton({ invoice }: { invoice: RecordRow }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const pay = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${invoice.id}/confirm-payment`, { method: 'POST' }),
    onSuccess: async (inv) => {
      queryClient.setQueryData(['records', 'INVOICE', invoice.id], inv);
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      toast('Payment confirmed');
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not confirm the payment', 'error'),
  });
  return <Button variant="outline" loading={pay.isPending} onClick={() => pay.mutate()}>Confirm payment</Button>;
}
