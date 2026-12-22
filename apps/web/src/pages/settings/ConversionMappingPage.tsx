import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, GitMerge, Lock, ShieldCheck, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorAlert, Notice, PageHeader, Select, Spinner, Tabs } from '@/components/ui';
import { api } from '@/lib/api';

export interface MappingPair { from: string; to: string }
export interface ConversionPath {
  source: string; target: string; sourceLabel: string; targetLabel: string;
  sourceFields: { key: string; label: string; kind: string }[];
  targetFields: { key: string; label: string; type: string; required: boolean; accepts: string[] }[];
  mappings: MappingPair[];
  system: { from: string; to: string; note?: string }[];
}

const pathId = (p: Pick<ConversionPath, 'source' | 'target'>) => `${p.source}>${p.target}`;
const CF = 'customFields.';

/** Source fields that fit a target custom field, standard ones first. */
export const choicesFor = (path: ConversionPath, target: ConversionPath['targetFields'][number]) =>
  path.sourceFields.filter((s) => target.accepts.includes(s.kind));

/**
 * For each target not yet mapped, a source custom field with the same API name or name (ignoring case)
 * that fits. Existing mappings are kept.
 */
export function matchByName(path: ConversionPath, current: Record<string, string>): Record<string, string> {
  const next = { ...current };
  const used = new Set(Object.values(next));
  for (const t of path.targetFields) {
    if (next[t.key]) continue;
    const norm = (s: string) => s.trim().toLowerCase();
    const hit = choicesFor(path, t).find((s) => !used.has(s.key)
      && ((s.key.startsWith(CF) && s.key.slice(CF.length) === t.key) || norm(s.label) === norm(t.label)));
    if (hit) { next[t.key] = hit.key; used.add(hit.key); }
  }
  return next;
}

const toDraft = (p: ConversionPath) => Object.fromEntries(p.mappings.map((m) => [m.to, m.from]));

/** Settings → Conversion mapping: which fields fill the custom fields of the records a conversion makes. */
export function ConversionMappingPage() {
  const q = useQuery({ queryKey: ['admin', 'conversion-mappings'], queryFn: ({ signal }) => api<ConversionPath[]>('/admin/conversion-mappings', { signal }) });
  const [selected, setSelected] = useState('LEAD>ACCOUNT');
  const path = q.data?.find((p) => pathId(p) === selected);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader icon={<GitMerge />} title="Conversion mapping"
        description="When a lead becomes an account, contact and deal, a deal starts a quote, or a quote becomes a sales order or invoice, choose which values fill the new record’s custom fields." />
      <Notice tone="slate" icon={<ShieldCheck />} title="Only custom fields can be mapped" className="mb-5">
        Standard fields, GST details, prices, billing terms, service dates, prorata and line items are always carried across by the app,
        exactly as before, so billing never changes because of a mapping. A value a field cannot take (for example a picklist value it does not have)
        is left out, and the conversion still goes through.
      </Notice>
      <ErrorAlert error={q.error} />
      {!q.data ? <Spinner label="Loading conversions" /> : (
        <>
          <Tabs value={selected} onChange={setSelected} className="mb-4"
            items={q.data.map((p) => ({
              id: pathId(p),
              label: <span className="inline-flex items-center gap-1">{p.sourceLabel} <ArrowRight className="size-3" aria-hidden /> {p.targetLabel}</span>,
              count: p.mappings.length || undefined,
            }))} />
          {path && <PathEditor key={pathId(path)} path={path} />}
        </>
      )}
    </div>
  );
}

function PathEditor({ path }: { path: ConversionPath }) {
  const qc = useQueryClient();
  const toast = useToast();
  const initial = useMemo(() => toDraft(path), [path]);
  const [draft, setDraft] = useState<Record<string, string>>(initial);
  useEffect(() => setDraft(initial), [initial]);
  const body = Object.entries(draft).filter(([, from]) => from).map(([to, from]) => ({ from, to }));
  const dirty = JSON.stringify(body) !== JSON.stringify(Object.entries(initial).map(([to, from]) => ({ from, to })));

  const save = useMutation({
    mutationFn: () => api<ConversionPath>(`/admin/conversion-mappings/${path.source}/${path.target}`, { method: 'PUT', body: { fields: body } }),
    onSuccess: (p) => {
      qc.setQueryData<ConversionPath[]>(['admin', 'conversion-mappings'], (all) => all?.map((x) => (pathId(x) === pathId(p) ? p : x)));
      toast(`${path.sourceLabel} → ${path.targetLabel} mapping saved`);
    },
  });

  const standard = (list: ConversionPath['sourceFields']) => list.filter((s) => !s.key.startsWith(CF));
  const custom = (list: ConversionPath['sourceFields']) => list.filter((s) => s.key.startsWith(CF));
  const targetPath = `/settings/modules/${path.target}`;

  return (
    <div className="space-y-5">
      <Card className="overflow-hidden">
        <CardHeader title={`Custom fields of the ${path.targetLabel.toLowerCase()}`}
          description={`Pick the ${path.sourceLabel.toLowerCase()} field that fills each one. Only fields of a matching type are offered.`} />
        {!path.targetFields.length ? (
          <EmptyState icon={<GitMerge className="size-6" />} title={`No custom fields on ${path.targetLabel.toLowerCase()}s yet`}
            action={<Link to={targetPath}><Button size="sm" variant="outline">Add custom fields</Button></Link>}>
            Add custom fields to the {path.targetLabel.toLowerCase()} layout, then map them here.
          </EmptyState>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-600">
                  <tr>
                    <th scope="col" className="px-5 py-2 text-left font-medium">{path.targetLabel} field</th>
                    <th scope="col" className="w-8" aria-hidden />
                    <th scope="col" className="px-5 py-2 text-left font-medium">Filled from the {path.sourceLabel.toLowerCase()}’s</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {path.targetFields.map((t) => {
                    const choices = choicesFor(path, t);
                    return (
                      <tr key={t.key}>
                        <th scope="row" className="px-5 py-2 text-left font-medium text-slate-800">
                          <span className="flex flex-wrap items-center gap-2">
                            {t.label}
                            <span className="text-[11px] font-normal text-slate-400">{t.type.toLowerCase().replace('_', ' ')}</span>
                            {t.required && !draft[t.key] && <Badge tone="amber" title="The conversion stops until this field has a value">Required, not mapped</Badge>}
                          </span>
                        </th>
                        <td className="text-slate-300"><ArrowRight className="size-4 rotate-180" aria-hidden /></td>
                        <td className="px-5 py-2">
                          <Select aria-label={`${t.label}: filled from`} className="h-9 w-full min-w-48 sm:w-72" value={draft[t.key] ?? ''} disabled={save.isPending}
                            onChange={(e) => setDraft((d) => ({ ...d, [t.key]: e.target.value }))}>
                            <option value="">{choices.length ? '— Not mapped —' : 'No field of a matching type'}</option>
                            {standard(choices).length > 0 && <optgroup label="Standard fields">{standard(choices).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</optgroup>}
                            {custom(choices).length > 0 && <optgroup label="Custom fields">{custom(choices).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</optgroup>}
                          </Select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ErrorAlert error={save.error} className="mx-5 mt-3" />
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
              <Button variant="ghost" size="sm" onClick={() => setDraft((d) => matchByName(path, d))} disabled={save.isPending}>
                <Wand2 className="size-4" /> Match fields with the same name
              </Button>
              {dirty && <Badge tone="amber" className="ml-auto">Unsaved changes</Badge>}
              <Button variant="outline" size="sm" className={dirty ? '' : 'ml-auto'} disabled={!dirty || save.isPending} onClick={() => setDraft(initial)}>Cancel</Button>
              <Button size="sm" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>Save mapping</Button>
            </div>
          </>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Carried across by the app" description="Always copied, and not changeable here." />
        <ul className="grid grid-cols-1 gap-x-6 px-5 pb-4 sm:grid-cols-2">
          {path.system.map((s, i) => (
            <li key={i} className="flex items-start gap-2 border-b border-slate-100 py-2 text-sm last:border-0">
              <Lock className="mt-0.5 size-3.5 shrink-0 text-slate-400" aria-hidden />
              <span className="min-w-0">
                <span className="text-slate-700">{s.from}</span> <ArrowRight className="inline size-3 text-slate-400" aria-hidden /> <span className="font-medium text-slate-900">{s.to}</span>
                {s.note && <span className="block text-xs text-slate-500">{s.note}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
