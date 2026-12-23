import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, CircleCheckBig, Clock, Copy, FileDown, FileOutput, History, Mail, MoreHorizontal, Pencil, Repeat, Send, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MODULE_ICONS } from '@/components/AppShell';
import { useAuth } from '@/lib/auth';
import { DeliverDialog, InvoiceShipFields, shipBody, shipReady, useInvoiceStock, useRecordFeatures, type ShipInput } from '@/components/records/features';
import { ActivitiesPanel, NotesPanel, ParticipantsCard, useNotes } from '@/components/records/activities';
import { LeadConvertDialog } from '@/components/records/LeadConvertDialog';
import { CoverageDialog, coverageText } from '@/components/records/coverage';
import { RelatedList } from '@/components/records/RelatedList';
import { EmailsPanel, SendEmailDialog } from '@/components/records/DocumentEmail';
import { InlineField, useRecordPatch, type Patch } from '@/components/records/InlineEdit';
import { useToast } from '@/components/Toast';
import {
  Avatar, Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Field, Input, Menu, MenuItem, Notice, PageSkeleton, Spinner, Tabs, Textarea,
} from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api, ApiError, downloadFile } from '@/lib/api';
import { formatCalendarDate, formatDateTime, inr, timeAgo, unitName } from '@/lib/format';
import { isFieldVisible, renderCustom, lookupText, recordTitle, renderValue, STATUS_FIELDS, statusTone } from '@/lib/fields';
import { useModuleByPath, useModuleMeta, usePipelines } from '@/lib/meta';
import { evaluateRules } from '@/lib/rules';
import type { CustomField, DocLine, FieldMeta, ModuleMeta, Page, RecordRow, TimelineItem } from '@/lib/types';
import { sectionColumns } from '@/lib/layout';
import { cn } from '@/lib/utils';

export function RecordDetailPage() {
  const { modulePath, id = '' } = useParams();
  const summary = useModuleByPath(modulePath);
  const meta = useModuleMeta(summary.data?.module);
  const record = useQuery({
    queryKey: ['records', summary.data?.module, id],
    queryFn: ({ signal }) => api<RecordRow>(`/${modulePath}/${id}`, { signal }),
    enabled: !!summary.data,
  });
  if (summary.known && !summary.data) return <NotFoundPage />;
  if (record.error instanceof ApiError && (record.error.status === 404 || record.error.status === 400)) return <NotFoundPage />;
  if (!meta.data || !record.data) {
    const err = meta.error ?? record.error;
    return err ? <div className="p-6"><ErrorAlert error={err} /></div> : <PageSkeleton />;
  }
  return <Detail key={record.data.id} meta={meta.data} row={record.data} />;
}

const ACTION_DOT: Record<string, string> = { CREATE: 'bg-emerald-500', UPDATE: 'bg-brand-500', DELETE: 'bg-red-500', RESTORE: 'bg-amber-500', SEATS_APPLIED: 'bg-emerald-500', PAYMENT_CONFIRMED: 'bg-emerald-500', INVOICE_CANCELLED: 'bg-red-500', NOTE_ADDED: 'bg-violet-500', NOTE_UPDATED: 'bg-violet-500', NOTE_DELETED: 'bg-red-500' };
/** Business events written next to field changes (quote versions, upsells, seats reaching a subscription). */
function eventVerb(action: string, meta: Record<string, unknown>): { text: string; link?: { to: string; label: string } } | null {
  const n = (k: string) => (typeof meta[k] === 'number' ? (meta[k] as number) : Array.isArray(meta[k]) ? (meta[k] as unknown[]).length : 0);
  const deal = typeof meta.dealId === 'string' ? { to: `/deals/${meta.dealId}`, label: 'Open deal' } : undefined;
  switch (action) {
    case 'QUOTE_VERSION': return { text: `Version ${n('revision')} saved with its PDF` };
    case 'EMAIL_SENT': return { text: `Emailed to ${Array.isArray(meta.to) ? (meta.to as string[]).join(', ') : 'the customer'}${n('revision') ? ` (version ${n('revision')})` : ''}${meta.delivered === false ? ' (not delivered: no mail server)' : ''}` };
    case 'UPSELL_CREATED': return { text: `Upsell deal created to add ${n('seats')} users`, link: deal };
    case 'CROSS_SELL_CREATED': return { text: `Cross-sell deal created for ${n('seats')} users`, link: deal };
    case 'RENEWAL_CREATED': return { text: `Renewal deal created for ${n('seats')} users`, link: deal };
    case 'SEATS_APPLIED': return { text: `Licences applied to the subscription (${n('changes')} line${n('changes') === 1 ? '' : 's'})` };
    case 'SEATS_PENDING': return { text: 'Licences recorded; they reach the subscription when payment is confirmed' };
    case 'INVOICE_CANCELLED': return { text: `Invoice cancelled${typeof meta.reason === 'string' && meta.reason ? `: ${meta.reason}` : ''}${n('reversed') ? '; licences taken back' : ''}` };
    case 'PAYMENT_REVERSED': return { text: 'Marked unpaid' };
    case 'COVERAGE_CHANGED': {
      const to = (meta.to ?? {}) as { type?: string | null; start?: string | null; end?: string | null };
      const what = coverageText({ coverageType: to.type ?? null, coverageStart: to.start ?? null, coverageEnd: to.end ?? null });
      return { text: `Coverage of “${String(meta.line ?? 'a line')}” ${what ? `set to ${what}` : 'removed'}` };
    }
    case 'PAYMENT_CONFIRMED': return { text: `Payment confirmed${n('appliedChanges') ? '; pending licences applied' : ''}` };
    case 'NOTE_ADDED': case 'NOTE_UPDATED': case 'NOTE_DELETED': {
      const verb = action === 'NOTE_ADDED' ? 'Note added' : action === 'NOTE_UPDATED' ? 'Note edited' : 'Note deleted';
      const what = typeof meta.title === 'string' && meta.title ? meta.title : typeof meta.excerpt === 'string' ? meta.excerpt : '';
      return { text: what ? `${verb}: “${what.length > 80 ? `${what.slice(0, 80)}…` : what}”` : verb };
    }
    default: return null;
  }
}

const HIDDEN_CHANGES = new Set(['updatedAt', 'version', 'searchText', 'customFields']);
const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const TIME = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });

function dayLabel(iso: string) {
  const d = new Date(iso);
  const key = (x: Date) => x.toDateString();
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  return key(d) === key(today) ? 'Today' : key(d) === key(yesterday) ? 'Yesterday' : DAY.format(d);
}

/** What happened to the record, newest first, grouped by day: who changed which field from what to what. */
function Timeline({ path, id, labels, recordLabel }: { path: string; id: string; labels: Map<string, string>; recordLabel: string }) {
  const q = useInfiniteQuery({
    queryKey: ['records', path, id, 'timeline'],
    queryFn: ({ pageParam, signal }) => api<Page<TimelineItem>>(`/${path}/${id}/timeline`, { query: { cursor: pageParam, limit: 25 }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const days: { label: string; items: TimelineItem[] }[] = [];
  for (const it of items) {
    const label = dayLabel(it.at);
    if (days.at(-1)?.label === label) days.at(-1)!.items.push(it);
    else days.push({ label, items: [it] });
  }
  const noun = recordLabel.toLowerCase();

  return (
    <Card id="timeline">
      <CardHeader title="Timeline" icon={<History />} description={`Every change to this ${noun}, newest first`} />
      <div className="px-5 pb-5">
        {q.isPending ? <Spinner /> : q.error ? <ErrorAlert error={q.error} /> : !items.length ? <p className="py-4 text-sm text-slate-500">No history yet.</p> : (
          <div className="space-y-6">
            {days.map((d) => (
              <section key={d.label} aria-label={d.label}>
                <h3 className="mb-3 inline-flex rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{d.label}</h3>
                <ol>
                  {d.items.map((it, i) => {
                    const who = it.actor?.name ?? (it.actorType === 'SYSTEM' ? 'System' : it.actorType);
                    const changes = Object.entries(it.changes ?? {}).filter(([f]) => !HIDDEN_CHANGES.has(f));
                    const event = eventVerb(it.action, (it.metadata ?? {}) as Record<string, unknown>);
                    const verb = event ? event.text : it.action === 'CREATE' ? `${recordLabel} created` : it.action === 'DELETE' ? `${recordLabel} deleted`
                      : it.action === 'RESTORE' ? `${recordLabel} restored` : changes.length === 1 ? `${labels.get(changes[0]![0]) ?? changes[0]![0]} updated` : `${recordLabel} updated`;
                    return (
                      <li key={it.id} className="grid grid-cols-[4.5rem_1.25rem_minmax(0,1fr)] gap-x-3">
                        <time dateTime={it.at} title={formatDateTime(it.at)} className="pt-0.5 text-right text-xs whitespace-nowrap text-slate-500 tabular">{TIME.format(new Date(it.at))}</time>
                        <div className="relative flex justify-center">
                          {i < d.items.length - 1 && <span className="absolute top-5 bottom-0 w-px bg-slate-200" aria-hidden />}
                          <span className={cn('relative mt-1 size-3 rounded-full ring-4 ring-white', ACTION_DOT[it.action] ?? 'bg-slate-400')} aria-hidden />
                        </div>
                        <div className="min-w-0 pb-5">
                          <p className="text-sm font-medium text-slate-900">{verb}{event?.link && <> · <Link to={event.link.to} className="text-brand-700 hover:underline">{event.link.label}</Link></>}</p>
                          {it.action === 'UPDATE' && changes.length > 0 && (
                            <ul className="mt-1.5 space-y-1 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs">
                              {changes.slice(0, 10).map(([field, c]) => {
                                const name = labels.get(field) ?? field;
                                const opaque = field.endsWith('Id') || field === 'lines';
                                return (
                                  <li key={field} className="break-words text-slate-600">
                                    <span className="font-medium text-slate-800">{name}</span>
                                    {opaque ? ' changed' : <> from <span className="text-slate-400 line-through">{show(c.old)}</span> to <span className="font-medium text-slate-900">{show(c.new)}</span></>}
                                  </li>
                                );
                              })}
                              {changes.length > 10 && <li className="text-slate-400">and {changes.length - 10} more</li>}
                            </ul>
                          )}
                          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-500"><Avatar name={who} size="xs" /> by {who} · {timeAgo(it.at)}</p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        )}
        {q.hasNextPage && <Button variant="outline" size="sm" className="mt-2" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Show older</Button>}
      </div>
    </Card>
  );
}

/** Stage path for deals; clicking a stage moves the deal there (stage gates still apply). */
function StagePath({ meta, row }: { meta: ModuleMeta; row: RecordRow }) {
  const pipelines = usePipelines();
  const queryClient = useQueryClient();
  const toast = useToast();
  const pipeline = pipelines.data?.find((p) => p.id === row.pipelineId);
  const move = useMutation({
    mutationFn: (stageId: string) => api<RecordRow>(`/${meta.path}/${row.id}`, { method: 'PATCH', body: { stageId }, headers: { 'If-Match': `"${row.version}"` } }),
    onSuccess: (saved) => { queryClient.setQueryData(['records', meta.module, row.id], saved); void queryClient.invalidateQueries({ queryKey: ['records'] }); toast(`Moved to ${lookupText(saved.stage)}`); },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not move the deal', 'error'),
  });
  if (!pipeline) return null;
  const currentIndex = pipeline.stages.findIndex((s) => s.id === row.stageId);
  return (
    <ol className="flex gap-1 overflow-x-auto" aria-label="Stage">
      {pipeline.stages.map((s, i) => {
        const current = s.id === row.stageId;
        const done = i < currentIndex && pipeline.stages[currentIndex]?.kind !== 'LOST';
        return (
          <li key={s.id} className="min-w-28 flex-1">
            <button
              type="button"
              disabled={!meta.can.edit || current || move.isPending}
              onClick={() => move.mutate(s.id)}
              aria-current={current ? 'step' : undefined}
              title={`${s.name} · ${s.probability}%`}
              className={cn('flex h-9 w-full cursor-pointer items-center justify-center gap-1 px-3 text-xs font-medium whitespace-nowrap transition-colors [clip-path:polygon(0_0,calc(100%-10px)_0,100%_50%,calc(100%-10px)_100%,0_100%,10px_50%)] first:[clip-path:polygon(0_0,calc(100%-10px)_0,100%_50%,calc(100%-10px)_100%,0_100%)] disabled:cursor-default',
                i === 0 && 'rounded-l-lg',
                current ? (s.kind === 'LOST' ? 'bg-red-500 text-white' : s.kind === 'WON' ? 'bg-emerald-600 text-white' : 'bg-brand-600 text-white')
                  : done ? 'bg-brand-100 text-brand-800' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
            >
              {done && <Check className="size-3.5" aria-hidden />}{s.name}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function LinesTable({ row, onCoverage }: { row: RecordRow; onCoverage?: (line: DocLine) => void }) {
  const lines = (row.lines as (DocLine & { serviceStart?: string | null; serviceEnd?: string | null; termEnd?: string | null; deliveredQty?: string; receivedQty?: string })[] | undefined) ?? [];
  const intra = row.taxMode === 'INTRA';
  const money = (v: unknown) => inr(String(v ?? '0'));
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50/70 text-xs text-slate-500">
            <tr>
              <th className="px-4 py-2.5 text-left font-medium">#</th>
              <th className="px-4 py-2.5 text-left font-medium">Item</th>
              <th className="px-4 py-2.5 text-left font-medium">HSN/SAC</th>
              <th className="px-4 py-2.5 text-right font-medium">Qty</th>
              <th className="px-4 py-2.5 text-right font-medium">Price</th>
              <th className="px-4 py-2.5 text-right font-medium">Disc</th>
              <th className="px-4 py-2.5 text-right font-medium">Taxable</th>
              <th className="px-4 py-2.5 text-right font-medium">GST</th>
              <th className="px-4 py-2.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => (
              <tr key={l.id ?? i} className="align-top">
                <td className="px-4 py-2.5 text-slate-400">{i + 1}</td>
                <td className="px-4 py-2.5">
                  <p className="text-slate-900">{l.description}</p>
                  {l.product && <Link to={`/products/${l.product.id}`} className="text-xs text-brand-700 hover:underline">{l.product.name}</Link>}
                  {l.serviceStart && (
                    <p className="text-xs text-slate-500">
                      {l.billingTerm && <Badge tone="sky" className="mr-1.5">{l.billingTerm}</Badge>}
                      Billed {formatCalendarDate(l.serviceStart)}{l.serviceEnd ? ` to ${formatCalendarDate(l.serviceEnd)}` : ''}{l.termEnd ? ` · subscription ends ${formatCalendarDate(l.termEnd)}` : ''}
                    </p>
                  )}
                  {(coverageText(l) || onCoverage) && (
                    <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      {coverageText(l) && <span>{coverageText(l)}</span>}
                      {onCoverage && (
                        <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => onCoverage(l)}>
                          {l.coverageType ? 'Edit coverage' : 'Add warranty / coverage'}
                        </button>
                      )}
                    </p>
                  )}
                  {l.deliveredQty !== undefined && Number(l.deliveredQty) > 0 && <Badge tone="green" className="mt-1">Delivered {Number(l.deliveredQty)}</Badge>}
                  {l.receivedQty !== undefined && Number(l.receivedQty) > 0 && <Badge tone="green" className="mt-1">Received {Number(l.receivedQty)}</Badge>}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{l.hsnSac ?? '—'}</td>
                <td className="px-4 py-2.5 text-right tabular">{Number(l.quantity)}{unitName(l.unit) ? ` ${unitName(l.unit)}` : ''}</td>
                <td className="px-4 py-2.5 text-right tabular">{money(l.unitPrice)}</td>
                <td className="px-4 py-2.5 text-right tabular">{Number(l.discountPercent) ? `${Number(l.discountPercent)}%` : '—'}</td>
                <td className="px-4 py-2.5 text-right tabular">{money(l.taxable)}</td>
                <td className="px-4 py-2.5 text-right text-xs text-slate-600 tabular">
                  {Number(l.taxRate)}%<br />{intra ? `${money(l.cgst)} + ${money(l.sgst)}` : money(l.igst)}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular">{money(l.total)}</td>
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={9} className="px-4 py-6 text-center text-sm text-slate-500">No lines yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto w-full max-w-sm space-y-1.5 border-t border-slate-100 px-5 py-4 text-sm">
        {[
          ['Sub total', row.subTotal], ['Discount', row.discountTotal], ['Taxable value', row.taxableTotal],
          ...(intra ? [['CGST', row.cgstTotal], ['SGST', row.sgstTotal]] : row.taxMode === 'INTER' ? [['IGST', row.igstTotal]] : []),
        ].map(([l, v]) => <div key={String(l)} className="flex justify-between text-slate-600"><dt>{String(l)}</dt><dd className="tabular">{money(v)}</dd></div>)}
        <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold text-slate-900"><dt>Grand total</dt><dd className="tabular">{money(row.grandTotal)}</dd></div>
      </dl>
    </Card>
  );
}

/** Up to four headline values shown under the title: money first, then dates and stage. */
function highlightFields(meta: ModuleMeta, statusName?: string): FieldMeta[] {
  const skip = new Set([...meta.titleFields, statusName, 'ownerId', 'accountId']);
  const score = (f: FieldMeta) => (f.name === 'grandTotal' || f.name === 'amount' ? 0 : f.type === 'currency' ? 1 : f.type === 'date' || f.type === 'datetime' ? 2 : f.type === 'lookup' ? 3 : 4);
  return meta.fields.filter((f) => f.list && !skip.has(f.name) && f.type !== 'textarea' && f.type !== 'address')
    .sort((a, b) => score(a) - score(b)).slice(0, 4);
}

/** Invoice fields that can still change after issue (the API and the invoice_lock trigger allow the same). */
/** Where custom fields sit until an admin places them (Settings → Layouts). */
const CUSTOM_SECTION = 'Additional information';
const ISSUED_EDITABLE = new Set(['dueDate', 'notes', 'terms', 'ownerId', 'dealId', 'endCustomerId', 'cloudTenantId']);

/** Where an invoice can go from each status. Each move runs its own flow (issue numbers it, Paid applies waiting licences, Cancelled takes licences back). */
const INVOICE_NEXT: Record<string, { to: string; label: string }[]> = {
  Draft: [{ to: 'Issued', label: 'Issued (issue the invoice)' }, { to: 'Cancelled', label: 'Cancelled' }],
  Issued: [{ to: 'Paid', label: 'Paid (payment received)' }, { to: 'Cancelled', label: 'Cancelled' }],
  Paid: [{ to: 'Issued', label: 'Issued (mark unpaid)' }, { to: 'Cancelled', label: 'Cancelled' }],
};
/** A proforma is finalised (numbered, ready to send), then converted to one tax invoice. */
const PROFORMA_NEXT: Record<string, { to: string; label: string }[]> = {
  Draft: [{ to: 'Sent', label: 'Sent (finalise the proforma)' }, { to: 'Cancelled', label: 'Cancelled' }],
  Sent: [{ to: 'Converted', label: 'Converted (make the tax invoice)' }, { to: 'Cancelled', label: 'Cancelled' }],
};

type TabId = 'overview' | 'activities' | 'notes' | 'emails' | 'timeline' | 'lines' | 'related';
const TAB_IDS: TabId[] = ['overview', 'activities', 'notes', 'emails', 'timeline', 'lines', 'related'];

function Detail({ meta, row }: { meta: ModuleMeta; row: RecordRow }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();
  // ?tab=notes (and the others) opens that tab, so a tab can be linked to.
  const [search] = useSearchParams();
  const [tab, setTab] = useState<TabId>(() => (TAB_IDS.includes(search.get('tab') as TabId) ? search.get('tab') as TabId : 'overview'));
  const canNotes = can('NOTE', 'view');
  const notes = useNotes(meta.module, row.id, canNotes);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [converting, setConverting] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issueDate, setIssueDate] = useState(String(row.invoiceDate ?? ''));
  const [ship, setShip] = useState<ShipInput>({ warehouseId: '', serials: {} });
  const proforma = meta.module === 'INVOICE' && row.invoiceType === 'Proforma';
  const issueStock = useInvoiceStock(row.id, issuing && meta.module === 'INVOICE' && !proforma);
  const title = recordTitle(meta, row);
  const Icon = MODULE_ICONS[meta.module];
  const actions = new Set(meta.features.actions ?? []);
  const converted = meta.module === 'LEAD' && !!row.convertedAt;
  const issued = meta.module === 'INVOICE' && row.status !== 'Draft';
  // Quotes, and invoices once issued, go to the customer by email with their PDF.
  const emailPath = meta.module === 'QUOTE' ? 'quotes' as const : meta.module === 'INVOICE' ? 'invoices' as const : null;
  const canEmail = !!emailPath && meta.can.edit && (meta.module === 'QUOTE' || (issued && row.status !== 'Cancelled'));
  const [emailing, setEmailing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const downloadPdf = async () => {
    setDownloading(true);
    try { await downloadFile(`/invoices/${row.id}/pdf`, `${String(row.number ?? 'invoice').replace(/[^\w.-]+/g, '-')}.pdf`); }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not download the PDF', 'error'); }
    finally { setDownloading(false); }
  };
  const features = useRecordFeatures(meta, row);

  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['records'] }); };
  const remove = useMutation({
    mutationFn: () => api(`/${meta.path}/${row.id}`, { method: 'DELETE' }),
    onSuccess: async () => { await refresh(); toast(`${meta.label} deleted`); navigate(`/${meta.path}`, { replace: true }); },
  });
  const convertDoc = useMutation({
    mutationFn: (to: 'SALES_ORDER' | 'INVOICE' | 'PROFORMA') => api<RecordRow>(`/${meta.path}/${row.id}/convert`, { method: 'POST', body: { to } }),
    onSuccess: async (doc, to) => {
      await refresh();
      toast(to === 'INVOICE' ? 'Draft invoice created' : to === 'PROFORMA' ? 'Draft proforma invoice created' : 'Sales order created');
      navigate(`/${to === 'SALES_ORDER' ? 'sales-orders' : 'invoices'}/${doc.id}`);
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Conversion failed', 'error'),
  });
  const issue = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${row.id}/issue`, {
      method: 'POST', body: { ...(issueDate ? { invoiceDate: issueDate } : {}), ...shipBody(issueStock.data, ship) },
    }),
    onSuccess: async (inv) => {
      queryClient.setQueryData(['records', meta.module, row.id], inv);
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['feature'] }), queryClient.invalidateQueries({ queryKey: ['inventory'] })]);
      setIssuing(false); setShip({ warehouseId: '', serials: {} });
      toast(proforma ? `Proforma ${String(inv.number)} finalised` : `Invoice ${String(inv.number)} issued`);
    },
  });
  const toTaxInvoice = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${row.id}/convert`, { method: 'POST', body: {} }),
    onSuccess: async (inv) => { await refresh(); toast('Draft tax invoice created'); navigate(`/invoices/${inv.id}`); },
    onError: (err) => toast(err instanceof Error ? err.message : 'Conversion failed', 'error'),
  });

  const [coverLine, setCoverLine] = useState<DocLine | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const invoiceMove = useMutation({
    mutationFn: (to: string) => api<RecordRow>(`/invoices/${row.id}/${to === 'Paid' ? 'confirm-payment' : 'mark-unpaid'}`, { method: 'POST' }),
    onSuccess: async (inv, to) => { queryClient.setQueryData(['records', meta.module, row.id], inv); await refresh(); toast(to === 'Paid' ? 'Invoice marked paid' : 'Invoice marked unpaid'); },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not change the status', 'error'),
  });
  const cancelInvoice = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${row.id}/cancel`, { method: 'POST', body: { reason: cancelReason.trim() || null } }),
    onSuccess: async (inv) => { queryClient.setQueryData(['records', meta.module, row.id], inv); await refresh(); setCancelling(false); toast('Invoice cancelled'); },
  });

  const custom = (row.customFields as Record<string, unknown> | null) ?? {};
  const rules = evaluateRules(meta, row, custom);
  // A task's or meeting's links (contact, lead, account, deal…) show only the ones it has.
  const shown = meta.fields.filter((f) => isFieldVisible(f, row) && rules.isVisible(f.name) && !(f.group && !row[f.name]));
  const customShown = meta.customFields.filter((c) => rules.isVisible(`customFields.${c.apiName}`));
  // Sections in the organisation's layout order, each with its standard and custom fields (Settings → Layouts).
  const sections = [...new Set([...meta.sections, ...customShown.map((c) => c.section ?? CUSTOM_SECTION)])]
    .filter((s) => s && (shown.some((f) => f.section === s) || customShown.some((c) => (c.section ?? CUSTOM_SECTION) === s)));
  const statusField = meta.fields.find((f) => STATUS_FIELDS.has(f.name) && f.name !== 'accountType');
  const statusValue = statusField ? String(row[statusField.name] ?? '') : '';
  const canChangeStatus = !!statusField && meta.can.edit && !converted && !statusField.readOnly && statusField.type === 'picklist' && !!statusField.options?.length;
  const invoiceNext = meta.module === 'INVOICE' && meta.can.edit ? (proforma ? PROFORMA_NEXT : INVOICE_NEXT)[statusValue] ?? [] : [];
  const moveInvoice = (to: string) => {
    if ((to === 'Issued' || to === 'Sent') && statusValue === 'Draft') { issue.reset(); setIssuing(true); return; }
    if (to === 'Converted') { toTaxInvoice.mutate(); return; }
    if (to === 'Cancelled') { cancelInvoice.reset(); setCancelReason(''); setCancelling(true); return; }
    invoiceMove.mutate(to);
  };
  const patcher = useRecordPatch(meta, row);
  const [editingField, setEditingField] = useState<string | null>(null);
  // On a sales order, Delivered is what a delivery does: picking it opens the Deliver dialog (serial numbers and all).
  const [delivering, setDelivering] = useState(false);
  const openGoods = ((row.lines as { productId?: string | null; isService?: boolean; quantity?: string; deliveredQty?: string }[] | undefined) ?? [])
    .some((l) => l.productId && !l.isService && Number(l.quantity ?? 0) > Number(l.deliveredQty ?? 0));
  // ?action=… : a flow asked for from elsewhere (the board), started once the record is here, then taken off the URL.
  const [params, setParams] = useSearchParams();
  const action = params.get('action');
  useEffect(() => {
    if (!action) return;
    setParams((p) => { const n = new URLSearchParams(p); n.delete('action'); return n; }, { replace: true });
    if (!meta.can.edit) return;
    if (action === 'convert' && meta.module === 'LEAD' && !converted) setConverting(true);
    else if (action === 'issue' && meta.module === 'INVOICE' && statusValue === 'Draft') { issue.reset(); setIssuing(true); }
    else if (action === 'convertProforma' && proforma && statusValue === 'Sent') toTaxInvoice.mutate();
    else if (action === 'cancel' && meta.module === 'INVOICE' && statusValue !== 'Cancelled') moveInvoice('Cancelled');
    else if (action === 'deliver' && meta.module === 'SALES_ORDER') pickStatus('Delivered');
    else if (action === 'receive' && meta.module === 'PURCHASE_ORDER') features.openDialog('receive');
  }, [action]); // eslint-disable-line react-hooks/exhaustive-deps
  const deliverInstead = (value: string) => {
    if (meta.module !== 'SALES_ORDER' || value !== 'Delivered' || !openGoods) return false;
    if (statusValue === 'Draft') {
      patcher.save({ status: 'Confirmed' }, { title: 'Confirm the order', onSaved: () => setDelivering(true), onError: (err) => toast(err instanceof Error ? err.message : 'Could not confirm the order', 'error') });
    } else setDelivering(true);
    return true;
  };
  const pickStatus = (value: string) => {
    if (!statusField || value === statusValue) return;
    if (deliverInstead(value)) return;
    patcher.save({ [statusField.name]: value }, {
      title: `${statusField.label}: ${value}`,
      onSaved: () => toast(`${statusField.label} set to ${value}`),
      onError: (err) => toast(err instanceof Error ? err.message : 'Could not update', 'error'),
    });
  };
  // Fields that can be changed in place on the overview: writable, not computed, and (on an issued invoice) still open.
  const canInline = meta.can.edit && !converted;
  const inlineStandard = (f: FieldMeta) => canInline && !f.readOnly && f.section !== 'System' && f.lookup?.module !== 'TERRITORY'
    && (!issued || ISSUED_EDITABLE.has(f.name));
  const inlineCustom = (c: CustomField) => canInline && !c.readOnly && c.type !== 'FORMULA';
  const saveField = (label: string) => (patch: Patch, done: () => void, fail: (err: unknown) => void) =>
    typeof patch.status === 'string' && deliverInstead(patch.status) ? done() : patcher.save(patch, { title: `Change ${label.toLowerCase()}`, onSaved: () => { done(); toast(`${label} updated`); }, onError: fail });
  const owner = lookupText(row.owner);
  const account = row.account as { id?: string; name?: string } | null | undefined;
  const highlights = highlightFields(meta, statusField?.name);
  const labels = new Map(meta.fields.map((f) => [f.name, f.label]));
  const link = (path: string, id: string, text: string) => <Link to={`/${path}/${id}`} className="text-brand-700 hover:underline">{text}</Link>;

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: 'overview', label: 'Overview' },
    ...(meta.features.activities ? [{ id: 'activities' as const, label: 'Activities' }] : []),
    ...(canNotes && !notes.isError ? [{ id: 'notes' as const, label: 'Notes', count: notes.data?.items.length }] : []),
    ...(emailPath ? [{ id: 'emails' as const, label: 'Emails' }] : []),
    { id: 'timeline', label: 'Timeline' },
    ...(meta.features.lines ? [{ id: 'lines' as const, label: 'Line items', count: ((row.lines as unknown[]) ?? []).length }] : []),
    ...(meta.related.length ? [{ id: 'related' as const, label: 'Related', count: meta.related.length }] : []),
  ];

  const sectionCards = (
    <>
      {sections.filter((s) => !(meta.features.lines && s === 'Totals')).map((s) => (
        <Card key={s}>
          <CardHeader title={s} />
          <dl className="grid grid-cols-1 gap-x-8 px-5 pb-2 sm:grid-cols-2">
            {sectionColumns<ReactNode>([
            ...shown.filter((f) => f.section === s).map((f) => {
              const v = renderValue(f, row, link);
              return { at: f, item: (
                <InlineField key={f.name} label={f.label} field={f} row={row}
                  editable={inlineStandard(f)} editing={editingField === f.name} onEditingChange={(on) => setEditingField(on ? f.name : null)}
                  onSave={saveField(f.label)} pending={patcher.pending}>
                  {f.type === 'email' && row[f.name] ? <a href={`mailto:${String(row[f.name])}`} className="text-brand-700 hover:underline">{String(row[f.name])}</a>
                    : f.type === 'phone' && row[f.name] ? <a href={`tel:${String(row[f.name])}`} className="text-brand-700 hover:underline">{String(row[f.name])}</a>
                    : STATUS_FIELDS.has(f.name) && v ? <Badge tone={statusTone(v)} dot>{v}</Badge> : v}
                </InlineField>
              ) };
            }),
            ...customShown.filter((c) => (c.section ?? CUSTOM_SECTION) === s).map((c) => ({ at: c, item: (
              <InlineField key={c.apiName} label={c.label} custom={c} row={row}
                editable={inlineCustom(c)} editing={editingField === `customFields.${c.apiName}`}
                onEditingChange={(on) => setEditingField(on ? `customFields.${c.apiName}` : null)}
                onSave={saveField(c.label)} pending={patcher.pending}>
                {renderCustom(c, row)}
              </InlineField>
            ) })),
            ]).map((column, i) => <div key={i}>{column}</div>)}
          </dl>
        </Card>
      ))}
    </>
  );

  return (
    <div>
      <div className="border-b border-slate-200/80 bg-white">
        <div className="mx-auto max-w-[1400px] px-4 sm:px-6 pt-4 pb-5">
          <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-xs text-slate-500">
            <Link to={`/${meta.path}`} className="hover:text-slate-800">{meta.plural}</Link>
            <ChevronRight className="size-3" aria-hidden />
            <span className="truncate text-slate-700">{title}</span>
          </nav>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-4">
              {Icon && (
                <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-50 to-brand-100 text-brand-600 ring-1 ring-brand-200/60">
                  <Icon className="size-6" aria-hidden />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-semibold tracking-tight text-slate-900">{title}</h1>
                  {typeof row.recordNo === 'string' && (
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600 ring-1 ring-slate-200 ring-inset" title="Record ID">{row.recordNo}</span>
                  )}
                  {canChangeStatus ? (
                    <Menu align="left" button={(t) => (
                      <button type="button" onClick={t} disabled={patcher.pending} aria-label={`Change ${statusField!.label.toLowerCase()}`}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-full focus-visible:outline-2 focus-visible:outline-brand-500">
                        {statusValue ? <Badge tone={statusTone(statusValue)} dot>{statusValue}</Badge> : <Badge tone="slate">Set {statusField!.label.toLowerCase()}</Badge>}
                        {patcher.pending && !editingField ? <Spinner className="size-3.5" /> : <ChevronDown className="size-3.5 text-slate-400" aria-hidden />}
                      </button>
                    )}>
                      {(close) => statusField!.options!.map((o) => (
                        <MenuItem key={o} icon={o === statusValue ? <Check /> : <span className="size-4" />} onClick={() => { close(); pickStatus(o); }}>{o}</MenuItem>
                      ))}
                    </Menu>
                  ) : invoiceNext.length ? (
                    <Menu align="left" button={(t) => (
                      <button type="button" onClick={t} disabled={invoiceMove.isPending} aria-label="Change status"
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-full focus-visible:outline-2 focus-visible:outline-brand-500">
                        <Badge tone={statusTone(statusValue)} dot>{statusValue}</Badge>
                        {invoiceMove.isPending ? <Spinner className="size-3.5" /> : <ChevronDown className="size-3.5 text-slate-400" aria-hidden />}
                      </button>
                    )}>
                      {(close) => (
                        <>
                          <MenuItem icon={<Check />} onClick={close}>{statusValue}</MenuItem>
                          {invoiceNext.map((o) => (
                            <MenuItem key={o.to} danger={o.to === 'Cancelled'} icon={<span className="size-4" />} onClick={() => { close(); moveInvoice(o.to); }}>{o.label}</MenuItem>
                          ))}
                        </>
                      )}
                    </Menu>
                  ) : statusValue && <Badge tone={statusTone(statusValue)} dot>{statusValue}</Badge>}
                  {meta.module === 'SALES_ORDER' && !!row.orderType && row.orderType !== 'New' && <Badge tone="violet">{String(row.orderType)}</Badge>}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
                  {account?.id && account.name && meta.module !== 'ACCOUNT' && (
                    <Link to={`/accounts/${account.id}`} className="hover:text-brand-700">{account.name}</Link>
                  )}
                  {owner && <span className="inline-flex items-center gap-1.5"><Avatar name={owner} size="xs" />{owner}</span>}
                  <span className="inline-flex items-center gap-1"><Clock className="size-3.5" aria-hidden />Updated {timeAgo(String(row.updatedAt))}</span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {features.actions}
              {meta.module === 'TASK' && meta.can.edit && statusValue !== 'Completed' && (
                <Button onClick={() => pickStatus('Completed')} loading={patcher.pending && !editingField}><CircleCheckBig className="size-4" /> Mark complete</Button>
              )}
              {actions.has('convert') && !converted && meta.can.edit && (
                <Button onClick={() => setConverting(true)}><Repeat className="size-4" /> Convert</Button>
              )}
              {actions.has('convertToSalesOrder') && (
                <Button variant="outline" loading={convertDoc.isPending && convertDoc.variables === 'SALES_ORDER'} onClick={() => convertDoc.mutate('SALES_ORDER')}>
                  <FileOutput className="size-4" /> Convert to sales order
                </Button>
              )}
              {actions.has('convertToInvoice') && (
                <Button variant="outline" loading={convertDoc.isPending && convertDoc.variables === 'INVOICE'} onClick={() => convertDoc.mutate('INVOICE')}>
                  <FileOutput className="size-4" /> Convert to invoice
                </Button>
              )}
              {actions.has('convertToInvoice') && (
                <Button variant="outline" loading={convertDoc.isPending && convertDoc.variables === 'PROFORMA'} onClick={() => convertDoc.mutate('PROFORMA')}>
                  <FileOutput className="size-4" /> Proforma invoice
                </Button>
              )}
              {actions.has('issue') && !issued && meta.can.edit && (
                <Button onClick={() => { issue.reset(); setIssuing(true); }}><Send className="size-4" /> {proforma ? 'Finalise proforma' : 'Issue invoice'}</Button>
              )}
              {proforma && statusValue === 'Sent' && meta.can.edit && (
                <Button loading={toTaxInvoice.isPending} onClick={() => toTaxInvoice.mutate()}><FileOutput className="size-4" /> Convert to tax invoice</Button>
              )}
              {canEmail && <Button variant="outline" onClick={() => setEmailing(true)}><Mail className="size-4" /> Send email</Button>}
              {meta.module === 'INVOICE' && issued && (
                <Button variant="outline" loading={downloading} onClick={() => void downloadPdf()}><FileDown className="size-4" /> PDF</Button>
              )}
              {meta.can.edit && !converted && (
                <Button variant="outline" onClick={() => navigate(`/${meta.path}/${row.id}/edit`)}><Pencil className="size-4" /> Edit</Button>
              )}
              {(meta.can.create || (meta.can.delete && !issued)) && (
                <Menu button={(t) => <Button variant="outline" size="icon" onClick={t} aria-label="More actions"><MoreHorizontal className="size-4" /></Button>}>
                  {(close) => (
                    <>
                      {meta.can.create && (
                        <MenuItem icon={<Copy />} onClick={() => { close(); navigate(`/${meta.path}/new?clone=${row.id}`); }}>Clone</MenuItem>
                      )}
                      {meta.can.delete && !issued && (
                        <MenuItem danger icon={<Trash2 />} onClick={() => { close(); remove.reset(); setConfirmDelete(true); }}>Delete</MenuItem>
                      )}
                    </>
                  )}
                </Menu>
              )}
            </div>
          </div>

          {highlights.length > 0 && (
            <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200/80 bg-slate-200/60 md:grid-cols-4">
              {highlights.map((f) => (
                <div key={f.name} className="bg-slate-50/60 px-4 py-3">
                  <dt className="text-xs text-slate-500">{f.label}</dt>
                  <dd className={cn('mt-0.5 truncate text-sm font-medium text-slate-900', f.type === 'currency' && 'text-base font-semibold tabular')}>
                    {renderValue(f, row, link) || <span className="font-normal text-slate-300">—</span>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {meta.module === 'DEAL' && <div className="mt-5"><StagePath meta={meta} row={row} /></div>}
        </div>
        <div className="mx-auto max-w-[1400px] px-4 sm:px-6">
          <Tabs value={tab} onChange={setTab} items={tabs} className="border-b-0" />
        </div>
      </div>

      <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
        <div className="min-w-0 space-y-5">
          {converted && (
            <Notice tone="green" icon={<Check />} title={`Converted ${timeAgo(String(row.convertedAt))}`}>
              {!!row.convertedAccountId && <Link className="underline" to={`/accounts/${String(row.convertedAccountId)}`}>Account</Link>}
              {!!row.convertedContactId && <>{' · '}<Link className="underline" to={`/contacts/${String(row.convertedContactId)}`}>Contact</Link></>}
              {!!row.convertedDealId && <>{' · '}<Link className="underline" to={`/deals/${String(row.convertedDealId)}`}>Deal</Link></>}
            </Notice>
          )}
          {features.banner}
          {tab === 'overview' && (
            <>
              {features.panels}
              {meta.module === 'MEETING' && <ParticipantsCard row={row} />}
              {sectionCards}
            </>
          )}
          {tab === 'activities' && meta.features.activities && <ActivitiesPanel meta={meta} row={row} title={title} />}
          {tab === 'notes' && canNotes && <NotesPanel module={meta.module} recordId={row.id} />}
          {tab === 'emails' && emailPath && <EmailsPanel path={emailPath} id={row.id} />}
          {tab === 'timeline' && <Timeline path={meta.path} id={row.id} labels={labels} recordLabel={meta.label} />}
          {tab === 'lines' && meta.features.lines && (
            <LinesTable row={row} onCoverage={meta.module === 'INVOICE' && issued && statusValue !== 'Cancelled' && meta.can.edit ? setCoverLine : undefined} />
          )}
          {tab === 'related' && meta.related.map((r) => (
            <RelatedList key={r.module + r.field} module={r.module} path={r.path} field={r.field} label={r.label} parentId={row.id} parentTitle={title} parent={row} />
          ))}
        </div>
      </div>

      {delivering && <DeliverDialog open onClose={() => setDelivering(false)} row={row} />}
      {emailing && emailPath && <SendEmailDialog open onClose={() => setEmailing(false)} path={emailPath} id={row.id} label={meta.label} />}
      {converting && <LeadConvertDialog lead={row} open={converting} onClose={() => setConverting(false)} />}
      {patcher.dialog}

      <Dialog open={issuing} onClose={() => setIssuing(false)} title={proforma ? 'Finalise proforma?' : 'Issue invoice?'} className={issueStock.data?.toShip.length ? 'max-w-3xl' : undefined}
        footer={<><Button variant="outline" onClick={() => setIssuing(false)}>Cancel</Button><Button loading={issue.isPending} disabled={!proforma && (issueStock.isLoading || !shipReady(issueStock.data, ship))} onClick={() => issue.mutate()}>{proforma ? 'Finalise' : 'Issue'}</Button></>}>
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600">
            {proforma
              ? 'Finalising gives the proforma its PI number, so it can be emailed or printed. It is not a tax invoice: no revenue, stock or licences move until it is converted to one.'
              : 'Issuing gives the invoice its number from the GSTIN’s series. After that its amounts, tax and customer cannot change; corrections go through a credit or debit note.'}
          </p>
          <Field label={proforma ? 'Proforma date' : 'Invoice date'}>{(p) => <Input {...p} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />}</Field>
          {!proforma && issueStock.data && <InvoiceShipFields stock={issueStock.data} value={ship} onChange={setShip} />}
          <ErrorAlert error={issueStock.error ?? issue.error} />
        </div>
      </Dialog>

      {meta.module === 'INVOICE' && <CoverageDialog invoiceId={row.id} line={coverLine} onClose={() => setCoverLine(null)} />}

      <Dialog open={cancelling} onClose={() => setCancelling(false)} title="Cancel invoice?"
        footer={<><Button variant="outline" onClick={() => setCancelling(false)}>Keep it</Button><Button variant="destructive" loading={cancelInvoice.isPending} onClick={() => cancelInvoice.mutate()}>Cancel invoice</Button></>}>
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600">
            {statusValue === 'Draft'
              ? 'The draft is kept, marked cancelled.'
              : 'The invoice keeps its number and amounts, marked cancelled. Licences it added to a subscription are taken back; licences waiting for payment will not be added.'}
          </p>
          <Field label="Reason">{(p) => <Textarea {...p} rows={2} maxLength={500} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />}</Field>
          <ErrorAlert error={cancelInvoice.error} />
        </div>
      </Dialog>

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete ${meta.label.toLowerCase()}?`}
        footer={<><Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button></>}>
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600"><strong>{title}</strong> will be moved out of lists and search. An administrator can restore it later.</p>
          <ErrorAlert error={remove.error} />
        </div>
      </Dialog>
    </div>
  );
}
