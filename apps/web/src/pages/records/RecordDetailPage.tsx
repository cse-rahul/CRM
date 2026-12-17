import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, FileOutput, Pencil, Repeat, Send, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { MODULE_ICONS } from '@/components/AppShell';
import { LeadConvertDialog } from '@/components/records/LeadConvertDialog';
import { RelatedList } from '@/components/records/RelatedList';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Field, Input, Spinner } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api, ApiError } from '@/lib/api';
import { formatDateTime, inr, timeAgo } from '@/lib/format';
import { formatCustom, lookupText, recordTitle, renderValue, STATUS_FIELDS, statusTone } from '@/lib/fields';
import { useModuleByPath, useModuleMeta, usePipelines } from '@/lib/meta';
import type { DocLine, ModuleMeta, Page, RecordRow, TimelineItem } from '@/lib/types';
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
    return err ? <div className="p-6"><ErrorAlert error={err} /></div> : <Spinner className="m-8" />;
  }
  return <Detail meta={meta.data} row={record.data} />;
}

const ACTION_TONE: Record<string, 'green' | 'brand' | 'red' | 'amber' | 'slate'> = { CREATE: 'green', UPDATE: 'brand', DELETE: 'red', RESTORE: 'amber' };
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function Timeline({ path, id }: { path: string; id: string }) {
  const q = useInfiniteQuery({
    queryKey: ['records', path, id, 'timeline'],
    queryFn: ({ pageParam, signal }) => api<Page<TimelineItem>>(`/${path}/${id}/timeline`, { query: { cursor: pageParam, limit: 25 }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card id="timeline" className="scroll-mt-4">
      <CardHeader title="Timeline" />
      <div className="px-5 py-4">
        {q.isPending ? <Spinner /> : q.error ? <ErrorAlert error={q.error} /> : !items.length ? <p className="text-sm text-slate-500">No history yet.</p> : (
          <ol className="relative space-y-4 border-l border-slate-200 pl-5">
            {items.map((it) => (
              <li key={it.id} className="text-sm">
                <span className="absolute -left-1.5 mt-1.5 size-3 rounded-full border-2 border-white bg-brand-400" aria-hidden />
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={ACTION_TONE[it.action] ?? 'slate'}>{it.action}</Badge>
                  <span className="text-slate-700">{it.actor?.name ?? (it.actorType === 'SYSTEM' ? 'System' : it.actorType)}</span>
                  <time dateTime={it.at} title={formatDateTime(it.at)} className="text-xs text-slate-500">{timeAgo(it.at)}</time>
                </div>
                {it.action === 'UPDATE' && it.changes && (
                  <ul className="mt-1.5 space-y-0.5 text-xs">
                    {Object.entries(it.changes).slice(0, 12).map(([field, c]) => (
                      <li key={field}>
                        <span className="font-medium text-slate-700">{field}</span>{' '}
                        <span className="text-slate-500 line-through">{show(c.old)}</span>{' → '}<span className="text-slate-900">{show(c.new)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
        {q.hasNextPage && <Button variant="link" size="sm" className="mt-3" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Show older</Button>}
      </div>
    </Card>
  );
}

/** Zoho-style stage path for deals; clicking a stage moves the deal there (stage gates still apply). */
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
    <ol className="mb-5 flex overflow-x-auto rounded-lg border border-slate-200 bg-white text-xs font-medium" aria-label="Stage">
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
              className={cn('flex h-10 w-full cursor-pointer items-center justify-center gap-1 border-r border-white px-3 whitespace-nowrap disabled:cursor-default',
                current ? (s.kind === 'LOST' ? 'bg-red-500 text-white' : s.kind === 'WON' ? 'bg-emerald-600 text-white' : 'bg-brand-600 text-white')
                  : done ? 'bg-brand-50 text-brand-800' : 'bg-slate-50 text-slate-600 hover:bg-slate-100')}
            >
              {done && <Check className="size-3.5" aria-hidden />}{s.name}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function LinesTable({ row }: { row: RecordRow }) {
  const lines = (row.lines as DocLine[] | undefined) ?? [];
  const intra = row.taxMode === 'INTRA';
  const money = (v: unknown) => inr(String(v ?? '0'));
  return (
    <Card id="lines" className="scroll-mt-4">
      <CardHeader title="Line items" />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr>
              <th className="px-4 py-2 text-left font-medium">#</th>
              <th className="px-4 py-2 text-left font-medium">Item</th>
              <th className="px-4 py-2 text-left font-medium">HSN/SAC</th>
              <th className="px-4 py-2 text-right font-medium">Qty</th>
              <th className="px-4 py-2 text-right font-medium">Price</th>
              <th className="px-4 py-2 text-right font-medium">Disc</th>
              <th className="px-4 py-2 text-right font-medium">Taxable</th>
              <th className="px-4 py-2 text-right font-medium">GST</th>
              <th className="px-4 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => (
              <tr key={l.id ?? i}>
                <td className="px-4 py-2 text-slate-500">{i + 1}</td>
                <td className="px-4 py-2">
                  <p className="text-slate-900">{l.description}</p>
                  {l.product && <Link to={`/products/${l.product.id}`} className="text-xs text-brand-700 hover:underline">{l.product.name}</Link>}
                </td>
                <td className="px-4 py-2 font-mono text-xs">{l.hsnSac ?? '—'}</td>
                <td className="px-4 py-2 text-right">{Number(l.quantity)}{l.unit ? ` ${l.unit}` : ''}</td>
                <td className="px-4 py-2 text-right">{money(l.unitPrice)}</td>
                <td className="px-4 py-2 text-right">{Number(l.discountPercent) ? `${Number(l.discountPercent)}%` : '—'}</td>
                <td className="px-4 py-2 text-right">{money(l.taxable)}</td>
                <td className="px-4 py-2 text-right text-xs text-slate-600">
                  {Number(l.taxRate)}%<br />{intra ? `${money(l.cgst)} + ${money(l.sgst)}` : money(l.igst)}
                </td>
                <td className="px-4 py-2 text-right font-medium">{money(l.total)}</td>
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={9} className="px-4 py-4 text-sm text-slate-500">No lines yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto w-80 space-y-1 border-t border-slate-200 px-5 py-3 text-sm">
        {[
          ['Sub total', row.subTotal], ['Discount', row.discountTotal], ['Taxable value', row.taxableTotal],
          ...(intra ? [['CGST', row.cgstTotal], ['SGST', row.sgstTotal]] : row.taxMode === 'INTER' ? [['IGST', row.igstTotal]] : []),
        ].map(([l, v]) => <div key={String(l)} className="flex justify-between text-slate-600"><dt>{String(l)}</dt><dd>{money(v)}</dd></div>)}
        <div className="flex justify-between border-t border-slate-200 pt-1.5 text-base font-semibold text-slate-900"><dt>Grand total</dt><dd>{money(row.grandTotal)}</dd></div>
      </dl>
    </Card>
  );
}

function Item({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('grid grid-cols-[minmax(8rem,40%)_1fr] gap-3 py-1.5', wide && 'sm:col-span-2 sm:grid-cols-[minmax(8rem,20%)_1fr]')}>
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="text-sm break-words whitespace-pre-line text-slate-900">{children || <span className="text-slate-400">—</span>}</dd>
    </div>
  );
}

function Detail({ meta, row }: { meta: ModuleMeta; row: RecordRow }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [converting, setConverting] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issueDate, setIssueDate] = useState(String(row.invoiceDate ?? ''));
  const title = recordTitle(meta, row);
  const Icon = MODULE_ICONS[meta.module];
  const actions = new Set(meta.features.actions ?? []);
  const converted = meta.module === 'LEAD' && !!row.convertedAt;
  const issued = meta.module === 'INVOICE' && row.status !== 'Draft';

  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['records'] }); };
  const remove = useMutation({
    mutationFn: () => api(`/${meta.path}/${row.id}`, { method: 'DELETE' }),
    onSuccess: async () => { await refresh(); toast(`${meta.label} deleted`); navigate(`/${meta.path}`, { replace: true }); },
  });
  const convertDoc = useMutation({
    mutationFn: (to: 'SALES_ORDER' | 'INVOICE') => api<RecordRow>(`/${meta.path}/${row.id}/convert`, { method: 'POST', body: { to } }),
    onSuccess: async (doc, to) => {
      await refresh();
      toast(to === 'INVOICE' ? 'Draft invoice created' : 'Sales order created');
      navigate(`/${to === 'INVOICE' ? 'invoices' : 'sales-orders'}/${doc.id}`);
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Conversion failed', 'error'),
  });
  const issue = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${row.id}/issue`, { method: 'POST', body: issueDate ? { invoiceDate: issueDate } : {} }),
    onSuccess: async (inv) => { queryClient.setQueryData(['records', meta.module, row.id], inv); await refresh(); setIssuing(false); toast(`Invoice ${String(inv.number)} issued`); },
  });

  const sections = meta.sections.filter((s) => meta.fields.some((f) => f.section === s));
  const statusField = meta.fields.find((f) => STATUS_FIELDS.has(f.name) && f.name !== 'accountType');
  const statusValue = statusField ? String(row[statusField.name] ?? '') : '';
  const subtitle = [
    lookupText(row.account), lookupText(row.owner) && `Owner: ${lookupText(row.owner)}`, `Modified ${timeAgo(String(row.updatedAt))}`,
  ].filter(Boolean).join(' · ');

  const nav = [
    { href: '#overview', label: 'Overview' },
    ...(meta.features.lines ? [{ href: '#lines', label: 'Line items' }] : []),
    ...meta.related.map((r) => ({ href: `#related-${r.module}`, label: r.label })),
    { href: '#timeline', label: 'Timeline' },
  ];

  return (
    <div className="p-5">
      <Link to={`/${meta.path}`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" aria-hidden /> {meta.plural}
      </Link>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {Icon && <div className="grid size-11 place-items-center rounded-lg bg-brand-50 text-brand-600"><Icon className="size-5" aria-hidden /></div>}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
              {statusValue && <Badge tone={statusTone(statusValue)}>{statusValue}</Badge>}
            </div>
            <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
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
          {actions.has('issue') && !issued && meta.can.edit && (
            <Button onClick={() => { issue.reset(); setIssuing(true); }}><Send className="size-4" /> Issue invoice</Button>
          )}
          {meta.can.edit && !converted && (
            <Button variant="outline" onClick={() => navigate(`/${meta.path}/${row.id}/edit`)}><Pencil className="size-4" /> Edit</Button>
          )}
          {meta.can.delete && !issued && (
            <Button variant="outline" className="text-red-700" onClick={() => { remove.reset(); setConfirmDelete(true); }}><Trash2 className="size-4" /> Delete</Button>
          )}
        </div>
      </div>

      {converted && (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          Converted {timeAgo(String(row.convertedAt))}:{' '}
          {!!row.convertedAccountId && <Link className="underline" to={`/accounts/${String(row.convertedAccountId)}`}>account</Link>}
          {!!row.convertedContactId && <>{' · '}<Link className="underline" to={`/contacts/${String(row.convertedContactId)}`}>contact</Link></>}
          {!!row.convertedDealId && <>{' · '}<Link className="underline" to={`/deals/${String(row.convertedDealId)}`}>deal</Link></>}
        </div>
      )}
      {meta.module === 'DEAL' && <StagePath meta={meta} row={row} />}

      <div className="grid gap-5 lg:grid-cols-[11rem_1fr]">
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-4 space-y-0.5 text-sm">
            {nav.map((n) => <li key={n.href}><a href={n.href} className="block rounded px-2 py-1.5 text-slate-600 hover:bg-white hover:text-slate-900">{n.label}</a></li>)}
          </ul>
        </nav>
        <div className="min-w-0 space-y-5">
          <div id="overview" className="scroll-mt-4 space-y-5">
            {sections.filter((s) => !(meta.features.lines && s === 'Totals')).map((s) => (
              <Card key={s}>
                <CardHeader title={s} />
                <dl className="grid gap-x-8 px-5 py-3 sm:grid-cols-2">
                  {meta.fields.filter((f) => f.section === s).map((f) => {
                    const v = renderValue(f, row, (path, id, text) => <Link to={`/${path}/${id}`} className="text-brand-700 hover:underline">{text}</Link>);
                    return (
                      <Item key={f.name} label={f.label} wide={f.type === 'textarea' || f.type === 'address'}>
                        {f.type === 'url' && row[f.name] ? <a href={String(row[f.name])} target="_blank" rel="noreferrer noopener" className="text-brand-700 hover:underline">{String(row[f.name])}</a>
                          : f.type === 'email' && row[f.name] ? <a href={`mailto:${String(row[f.name])}`} className="text-brand-700 hover:underline">{String(row[f.name])}</a>
                          : STATUS_FIELDS.has(f.name) && v ? <Badge tone={statusTone(v)}>{v}</Badge> : v}
                      </Item>
                    );
                  })}
                </dl>
              </Card>
            ))}
            {!!meta.customFields.length && (
              <Card>
                <CardHeader title="Additional information" />
                <dl className="grid gap-x-8 px-5 py-3 sm:grid-cols-2">
                  {meta.customFields.map((c) => <Item key={c.apiName} label={c.label}>{formatCustom(c, row)}</Item>)}
                </dl>
              </Card>
            )}
          </div>
          {meta.features.lines && <LinesTable row={row} />}
          {meta.related.map((r) => (
            <RelatedList key={r.module} module={r.module} path={r.path} field={r.field} label={r.label} parentId={row.id} parentTitle={title} />
          ))}
          <Timeline path={meta.path} id={row.id} />
        </div>
      </div>

      {converting && <LeadConvertDialog lead={row} open={converting} onClose={() => setConverting(false)} />}

      <Dialog open={issuing} onClose={() => setIssuing(false)} title="Issue invoice?">
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600">
            Issuing gives the invoice its number from the GSTIN’s series. After that its amounts, tax and customer cannot change;
            corrections go through a credit or debit note.
          </p>
          <Field label="Invoice date">{(p) => <Input {...p} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />}</Field>
          <ErrorAlert error={issue.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setIssuing(false)}>Cancel</Button>
            <Button loading={issue.isPending} onClick={() => issue.mutate()}>Issue</Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete ${meta.label.toLowerCase()}?`}>
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600"><strong>{title}</strong> will be moved out of lists and search. An administrator can restore it later.</p>
          <ErrorAlert error={remove.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
