import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { ErrorAlert, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatCalendarDate, inr } from '@/lib/format';
import { boardMove } from '@/lib/board';
import { lookupText, recordTitle, statusTone } from '@/lib/fields';
import { usePipelines } from '@/lib/meta';
import type { FilterCondition, ListPage, ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Decimal } from '@crm/money';

const KIND_STYLE = { OPEN: 'border-t-brand-500', WON: 'border-t-emerald-500', LOST: 'border-t-red-400' } as const;

/** A module's board: deals by pipeline stage, other modules by their status. */
export function KanbanBoard({ meta, conditions }: { meta: ModuleMeta; conditions: FilterCondition[] }) {
  return meta.features.kanban === 'stageId' ? <DealBoard meta={meta} conditions={conditions} /> : <StatusBoard meta={meta} conditions={conditions} />;
}

/** Deals by stage. Dragging a card to another column moves the deal (stage gates apply on the server). */
function DealBoard({ meta, conditions }: { meta: ModuleMeta; conditions: FilterCondition[] }) {
  const pipelines = usePipelines();
  const [pipelineId, setPipelineId] = useState<string>('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();

  useEffect(() => {
    if (!pipelineId && pipelines.data?.length) setPipelineId((pipelines.data.find((p) => p.isDefault) ?? pipelines.data[0]!).id);
  }, [pipelines.data, pipelineId]);
  const pipeline = pipelines.data?.find((p) => p.id === pipelineId);

  const all = [...conditions, { field: 'pipelineId', op: 'eq', value: pipelineId } as FilterCondition];
  const deals = useQuery({
    queryKey: ['records', meta.module, 'kanban', all],
    queryFn: ({ signal }) => api<ListPage>(`/${meta.path}`, { query: { limit: 200, sort: '-updatedAt', filter: JSON.stringify(all) }, signal }),
    enabled: !!pipelineId,
  });

  const move = useMutation({
    mutationFn: ({ deal, stageId }: { deal: RecordRow; stageId: string }) =>
      api<RecordRow>(`/${meta.path}/${deal.id}`, { method: 'PATCH', body: { stageId }, headers: { 'If-Match': `"${deal.version}"` } }),
    onSuccess: (_, v) => {
      toast(`Moved to ${pipeline?.stages.find((s) => s.id === v.stageId)?.name}`);
      void queryClient.invalidateQueries({ queryKey: ['records', meta.module] });
    },
    onError: (err) => {
      toast(err instanceof ApiError ? err.message : 'Could not move the deal', 'error');
      void queryClient.invalidateQueries({ queryKey: ['records', meta.module] });
    },
  });

  if (pipelines.isPending) return <Spinner className="m-8" />;
  if (pipelines.error) return <ErrorAlert error={pipelines.error} />;
  if (!pipeline) return <p className="p-6 text-sm text-slate-500">No pipelines yet. An administrator can add one in Settings.</p>;

  const items = deals.data?.items ?? [];
  const byStage = (id: string) => items.filter((d) => d.stageId === id);

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {pipelines.data!.length > 1 && (
        <Select aria-label="Pipeline" className="mb-3 w-60" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
          {pipelines.data!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      )}
      <ErrorAlert error={deals.error} className="mb-3" />
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
        {pipeline.stages.map((s) => {
          const cards = byStage(s.id);
          const sum = cards.reduce((acc, d) => (d.amount ? acc.plus(String(d.amount)) : acc), new Decimal(0));
          return (
            <section
              key={s.id}
              aria-label={s.name}
              onDragOver={(e) => { e.preventDefault(); setOver(s.id); }}
              onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                const deal = items.find((d) => d.id === dragging);
                if (deal && deal.stageId !== s.id) move.mutate({ deal, stageId: s.id });
                setDragging(null);
              }}
              className={cn('flex w-72 shrink-0 flex-col rounded-lg border border-t-4 border-slate-200 bg-slate-100/70', KIND_STYLE[s.kind], over === s.id && 'ring-2 ring-brand-300')}
            >
              <header className="px-3 py-2">
                <p className="text-sm font-semibold text-slate-900">{s.name} <span className="font-normal text-slate-500">· {cards.length}</span></p>
                <p className="text-xs text-slate-500">{inr(sum.toFixed(2))} · {s.probability}%</p>
              </header>
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
                {deals.isPending && <Spinner className="m-2" />}
                {cards.map((d) => (
                  <article
                    key={d.id}
                    draggable={meta.can.edit}
                    onDragStart={() => setDragging(d.id)}
                    onDragEnd={() => setDragging(null)}
                    className={cn('cursor-grab rounded-md border border-slate-200 bg-white p-3 shadow-sm active:cursor-grabbing', dragging === d.id && 'opacity-50')}
                  >
                    <Link to={`/${meta.path}/${d.id}`} className="text-sm font-medium text-brand-700 hover:underline">{String(d.name)}</Link>
                    {!!d.account && <p className="text-xs text-slate-600">{lookupText(d.account)}</p>}
                    <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
                      <span>{d.amount ? inr(String(d.amount)) : '—'}</span>
                      <span>{d.closingDate ? formatCalendarDate(String(d.closingDate)) : ''}</span>
                    </div>
                    {!!d.owner && <p className="mt-1 text-xs text-slate-400">{lookupText(d.owner)}</p>}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

const TONE_BORDER: Record<ReturnType<typeof statusTone>, string> = {
  slate: 'border-t-slate-400', brand: 'border-t-brand-500', green: 'border-t-emerald-500', amber: 'border-t-amber-400',
  red: 'border-t-red-400', sky: 'border-t-sky-400', violet: 'border-t-violet-400',
};
const AMOUNT_FIELDS = ['grandTotal', 'amount'];
const DATE_FIELDS = ['dueDate', 'validUntil', 'orderDate', 'invoiceDate', 'poDate', 'quoteDate'];
const BOARD_LIMIT = 200;

/**
 * Records by status, one column per value of the status picklist (and any retired value records still hold).
 * Dropping a card runs what that move means: a plain status change, a payment step, or the record's own flow
 * (issue, cancel, deliver, receive, convert), opened on the record so its checks and dialogs apply.
 */
function StatusBoard({ meta, conditions }: { meta: ModuleMeta; conditions: FilterCondition[] }) {
  const field = meta.fields.find((f) => f.name === meta.features.kanban);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [dragging, setDragging] = useState<RecordRow | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const records = useQuery({
    queryKey: ['records', meta.module, 'kanban', conditions],
    queryFn: ({ signal }) => api<ListPage>(`/${meta.path}`, {
      query: { limit: BOARD_LIMIT, sort: '-updatedAt', count: true, filter: conditions.length ? JSON.stringify(conditions) : undefined }, signal,
    }),
  });
  const items = useMemo(() => records.data?.items ?? [], [records.data]);
  const key = field?.name ?? 'status';
  const valueOf = (r: RecordRow) => String(r[key] ?? '');
  // The picklist's values, then any value records hold that is no longer in the list.
  const columns = useMemo(() => {
    const listed = field?.options ?? [];
    return [...listed, ...[...new Set(items.map(valueOf).filter((v) => v && !listed.includes(v)))]];
  }, [field, items]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountField = meta.fields.find((f) => AMOUNT_FIELDS.includes(f.name) && f.type === 'currency');
  const dateField = DATE_FIELDS.map((n) => meta.fields.find((f) => f.name === n)).find(Boolean);
  const party = (r: RecordRow) => lookupText(r.account ?? r.vendor) || (typeof r.company === 'string' ? r.company : '');
  const editable = meta.can.edit && !!field && (!field.readOnly || meta.module === 'INVOICE');

  const done = (message: string) => { toast(message); void queryClient.invalidateQueries({ queryKey: ['records', meta.module] }); };
  const failed = (err: unknown) => {
    toast(err instanceof ApiError ? err.message : 'Could not move the record', 'error');
    void queryClient.invalidateQueries({ queryKey: ['records', meta.module] });
  };
  const patch = useMutation({
    mutationFn: ({ r, to }: { r: RecordRow; to: string }) =>
      api<RecordRow>(`/${meta.path}/${r.id}`, { method: 'PATCH', body: { [key]: to }, headers: { 'If-Match': `"${r.version}"` } }),
    onSuccess: (_, v) => done(`${recordTitle(meta, v.r)} moved to ${v.to}`),
    onError: failed,
  });
  const post = useMutation({
    mutationFn: ({ r, path }: { r: RecordRow; path: string; to: string }) => api<RecordRow>(`/${meta.path}/${r.id}/${path}`, { method: 'POST' }),
    onSuccess: (_, v) => done(`${recordTitle(meta, v.r)} moved to ${v.to}`),
    onError: failed,
  });

  const drop = (r: RecordRow, to: string) => {
    const m = boardMove(meta.module, valueOf(r), to);
    if (m.kind === 'blocked') { if (valueOf(r) !== to) toast(m.reason, 'error'); return; }
    if (m.kind === 'patch') patch.mutate({ r, to });
    else if (m.kind === 'post') post.mutate({ r, path: m.path, to });
    else { toast(m.message); navigate(`/${meta.path}/${r.id}?action=${m.action}`); }
  };

  if (!field) return <p className="p-6 text-sm text-slate-500">This module has no status to group by.</p>;
  const total = records.data?.total ?? 0;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ErrorAlert error={records.error} className="mb-3" />
      {total > items.length && (
        <p className="mb-2 text-xs text-slate-500">Showing the {items.length} most recently changed of {total}. Use the filter to narrow the board.</p>
      )}
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
        {columns.map((col) => {
          const cards = items.filter((r) => valueOf(r) === col);
          const sum = amountField ? cards.reduce((acc, r) => (r[amountField.name] ? acc.plus(String(r[amountField.name])) : acc), new Decimal(0)) : null;
          const move = dragging ? boardMove(meta.module, valueOf(dragging), col) : null;
          const target = !!move && move.kind !== 'blocked';
          const retired = !(field.options ?? []).includes(col);
          return (
            <section
              key={col}
              aria-label={col}
              onDragOver={(e) => { if (target) { e.preventDefault(); setOver(col); } }}
              onDragLeave={() => setOver((o) => (o === col ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); if (dragging) drop(dragging, col); setDragging(null); }}
              className={cn('flex w-72 shrink-0 flex-col rounded-lg border border-t-4 border-slate-200 bg-slate-100/70 transition-opacity', TONE_BORDER[statusTone(col)],
                over === col && 'ring-2 ring-brand-300', dragging && !target && valueOf(dragging) !== col && 'opacity-50')}
            >
              <header className="px-3 py-2">
                <p className="text-sm font-semibold text-slate-900">{col} <span className="font-normal text-slate-500">· {cards.length}</span></p>
                <p className="text-xs text-slate-500">
                  {sum ? inr(sum.toFixed(2)) : retired ? 'No longer in the list' : '\u00a0'}
                  {dragging && move?.kind === 'open' && <span className="ml-1 text-brand-700">· opens the record</span>}
                </p>
              </header>
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
                {records.isPending && <Spinner className="m-2" />}
                {cards.map((r) => (
                  <article
                    key={r.id}
                    draggable={editable}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDragging(r); }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    className={cn('rounded-md border border-slate-200 bg-white p-3 shadow-sm', editable && 'cursor-grab active:cursor-grabbing', dragging?.id === r.id && 'opacity-50')}
                  >
                    <Link to={`/${meta.path}/${r.id}`} className="text-sm font-medium text-brand-700 hover:underline">{recordTitle(meta, r)}</Link>
                    {party(r) && <p className="truncate text-xs text-slate-600">{party(r)}</p>}
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span>{amountField && r[amountField.name] ? inr(String(r[amountField.name])) : (typeof r.email === 'string' ? r.email : '')}</span>
                      <span>{dateField && r[dateField.name] ? formatCalendarDate(String(r[dateField.name])) : ''}</span>
                    </div>
                    {!!r.owner && <p className="mt-1 text-xs text-slate-400">{lookupText(r.owner)}</p>}
                    {/* Touch screens cannot drag: move from a list instead. */}
                    {editable && (
                      <Select aria-label={`Move ${recordTitle(meta, r)}`} className="mt-2 h-8 py-0 text-xs can-hover:hidden" value=""
                        onChange={(e) => { if (e.target.value) drop(r, e.target.value); }}>
                        <option value="">Move to…</option>
                        {columns.filter((c) => boardMove(meta.module, valueOf(r), c).kind !== 'blocked').map((c) => <option key={c} value={c}>{c}</option>)}
                      </Select>
                    )}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
