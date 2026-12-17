import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { ErrorAlert, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatCalendarDate, inr } from '@/lib/format';
import { lookupText } from '@/lib/fields';
import { usePipelines } from '@/lib/meta';
import type { FilterCondition, ListPage, ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Decimal } from '@crm/money';

const KIND_STYLE = { OPEN: 'border-t-brand-500', WON: 'border-t-emerald-500', LOST: 'border-t-red-400' } as const;

/** Deals by stage. Dragging a card to another column moves the deal (stage gates apply on the server). */
export function KanbanBoard({ meta, conditions }: { meta: ModuleMeta; conditions: FilterCondition[] }) {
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
