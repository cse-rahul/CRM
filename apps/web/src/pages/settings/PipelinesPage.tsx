import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, ErrorAlert, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useModuleMeta, usePipelines } from '@/lib/meta';
import type { Pipeline, PipelineStage } from '@/lib/types';

type StageDraft = Pick<PipelineStage, 'name' | 'kind' | 'probability' | 'requiredFields'> & { id?: string };

function PipelineEditor({ pipeline, onSaved }: { pipeline: Pipeline | null; onSaved: () => void }) {
  const dealMeta = useModuleMeta('DEAL');
  const toast = useToast();
  const [name, setName] = useState(pipeline?.name ?? 'New pipeline');
  const [isDefault, setIsDefault] = useState(pipeline?.isDefault ?? false);
  const [stages, setStages] = useState<StageDraft[]>(() => pipeline?.stages.map(({ id, name, kind, probability, requiredFields }) => ({ id, name, kind, probability, requiredFields }))
    ?? [{ name: 'Qualification', kind: 'OPEN', probability: 10, requiredFields: [] }, { name: 'Closed won', kind: 'WON', probability: 100, requiredFields: [] }, { name: 'Closed lost', kind: 'LOST', probability: 0, requiredFields: [] }]);
  useEffect(() => {
    if (pipeline) {
      setName(pipeline.name); setIsDefault(pipeline.isDefault);
      setStages(pipeline.stages.map(({ id, name, kind, probability, requiredFields }) => ({ id, name, kind, probability, requiredFields })));
    }
  }, [pipeline]);

  const gateFields = (dealMeta.data?.fields ?? []).filter((f) => !f.readOnly && !['name', 'stageId', 'pipelineId', 'ownerId', 'territoryId'].includes(f.name));
  const save = useMutation({
    mutationFn: () => api(pipeline ? `/admin/pipelines/${pipeline.id}` : '/admin/pipelines', { method: pipeline ? 'PUT' : 'POST', body: { name: name.trim(), isDefault, stages } }),
    onSuccess: () => { toast('Pipeline saved'); onSaved(); },
  });
  const set = (i: number, patch: Partial<StageDraft>) => setStages((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const swap = (i: number, j: number) => setStages((s) => { const n = [...s]; [n[i], n[j]] = [n[j]!, n[i]!]; return n; });

  return (
    <Card>
      <CardHeader title={pipeline ? `Edit ${pipeline.name}` : 'New pipeline'} />
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-center gap-4">
          <Input aria-label="Pipeline name" className="max-w-xs" value={name} onChange={(e) => setName(e.target.value)} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-600" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> Default for new deals</label>
        </div>
        <table className="w-full text-sm">
          <thead className="text-xs text-slate-600">
            <tr>
              <th className="py-1 text-left font-medium">Stage</th><th className="py-1 text-left font-medium">Type</th>
              <th className="py-1 text-left font-medium">Probability %</th><th className="py-1 text-left font-medium">Required to enter (stage gate)</th><th />
            </tr>
          </thead>
          <tbody>
            {stages.map((s, i) => (
              <tr key={s.id ?? `n${i}`} className="align-top">
                <td className="py-1 pr-2"><Input aria-label={`Stage ${i + 1} name`} value={s.name} onChange={(e) => set(i, { name: e.target.value })} /></td>
                <td className="py-1 pr-2">
                  <Select aria-label={`Stage ${i + 1} type`} value={s.kind} onChange={(e) => set(i, { kind: e.target.value as StageDraft['kind'] })}>
                    <option value="OPEN">Open</option><option value="WON">Won</option><option value="LOST">Lost</option>
                  </Select>
                </td>
                <td className="w-28 py-1 pr-2"><Input aria-label={`Stage ${i + 1} probability`} inputMode="numeric" value={String(s.probability)} onChange={(e) => set(i, { probability: Math.min(100, Number(e.target.value.replace(/\D/g, '') || 0)) })} /></td>
                <td className="py-1 pr-2">
                  <div className="flex flex-wrap gap-1">
                    {s.requiredFields.map((f) => (
                      <Badge key={f} tone="amber" className="gap-1">
                        {gateFields.find((g) => g.name === f)?.label ?? f}
                        <button type="button" aria-label={`Remove ${f}`} className="cursor-pointer" onClick={() => set(i, { requiredFields: s.requiredFields.filter((x) => x !== f) })}>×</button>
                      </Badge>
                    ))}
                    <select aria-label={`Add required field to stage ${i + 1}`} className="h-7 rounded border border-slate-300 text-xs" value=""
                      onChange={(e) => e.target.value && set(i, { requiredFields: [...s.requiredFields, e.target.value] })}>
                      <option value="">+ field</option>
                      {gateFields.filter((g) => !s.requiredFields.includes(g.name)).map((g) => <option key={g.name} value={g.name}>{g.label}</option>)}
                    </select>
                  </div>
                </td>
                <td className="py-1 whitespace-nowrap">
                  <Button variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp className="size-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label="Move down" disabled={i === stages.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown className="size-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label="Remove stage" onClick={() => setStages((x) => x.filter((_, j) => j !== i))}><Trash2 className="size-4 text-slate-400" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button variant="outline" size="sm" onClick={() => setStages((s) => [...s, { name: '', kind: 'OPEN', probability: 50, requiredFields: [] }])}><Plus className="size-4" /> Add stage</Button>
        <ErrorAlert error={save.error} />
        <div className="flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()} disabled={!name.trim() || stages.some((s) => !s.name.trim())}>Save pipeline</Button></div>
      </div>
    </Card>
  );
}

export function PipelinesPage() {
  const pipelines = usePipelines();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const current = selected === 'new' ? null : pipelines.data?.find((p) => p.id === (selected ?? pipelines.data?.[0]?.id)) ?? null;
  const onSaved = () => { void queryClient.invalidateQueries({ queryKey: ['pipelines'] }); if (selected === 'new') setSelected(null); };

  return (
    <div className="max-w-5xl">
      <PageHeader title="Pipelines and stages" description="Deal stages, their win probability and the fields a deal must have before it can enter a stage."
        actions={<Button onClick={() => setSelected('new')}><Plus className="size-4" /> New pipeline</Button>} />
      {pipelines.isPending ? <Spinner /> : (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            {pipelines.data?.map((p) => (
              <Button key={p.id} size="sm" variant={current?.id === p.id && selected !== 'new' ? 'secondary' : 'outline'} onClick={() => setSelected(p.id)}>
                {p.name}{p.isDefault ? ' (default)' : ''}
              </Button>
            ))}
          </div>
          <PipelineEditor key={selected === 'new' ? 'new' : current?.id} pipeline={selected === 'new' ? null : current} onSaved={onSaved} />
        </>
      )}
    </div>
  );
}
