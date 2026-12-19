import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, GripVertical, LayoutTemplate, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, Checkbox, Dialog, ErrorAlert, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useModules } from '@/lib/meta';
import { cn } from '@/lib/utils';

export interface LayoutField {
  key: string; label: string; defaultLabel: string; type: string; custom: boolean; required: boolean; unique: boolean; canBeUnique: boolean;
}
export interface LayoutSection { name: string; fields: LayoutField[] }
interface Editor { module: string; label: string; plural: string; sections: LayoutSection[] }
/** A section being edited: a stable id for React keys while its name changes. */
export interface DraftSection extends LayoutSection { id: string }
interface FieldRef { section: number; index: number }

let seq = 0;
const nextId = () => `s${++seq}`;
export const toDraft = (sections: LayoutSection[]): DraftSection[] => sections.map((s) => ({ ...s, id: nextId(), fields: [...s.fields] }));

/** Move a field to another place: before `to.index` in section `to.section` (index = length appends). */
export function moveField(sections: DraftSection[], from: FieldRef, to: FieldRef): DraftSection[] {
  const next = sections.map((s) => ({ ...s, fields: [...s.fields] }));
  const [field] = next[from.section]!.fields.splice(from.index, 1);
  if (!field) return sections;
  let index = to.index;
  if (from.section === to.section && from.index < to.index) index -= 1;
  next[to.section]!.fields.splice(Math.max(0, Math.min(index, next[to.section]!.fields.length)), 0, field);
  return next;
}

/** Move a section to another position. */
export function moveSection(sections: DraftSection[], from: number, to: number): DraftSection[] {
  if (to < 0 || to >= sections.length || from === to) return sections;
  const next = [...sections];
  const [s] = next.splice(from, 1);
  next.splice(to, 0, s!);
  return next;
}

/** The request body: section order with field keys, every field's name, the unique fields. */
export function layoutBody(sections: DraftSection[]) {
  const fields = sections.flatMap((s) => s.fields);
  return {
    sections: sections.map((s) => ({ name: s.name.trim(), fields: s.fields.map((f) => f.key) })),
    labels: Object.fromEntries(fields.map((f) => [f.key, f.label.trim()])),
    unique: fields.filter((f) => f.unique).map((f) => f.key),
  };
}

/** Problems to fix before saving: empty or repeated section names, empty field names. */
export function layoutProblems(sections: DraftSection[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of sections) {
    const n = s.name.trim().toLowerCase();
    if (!n) out.push('Every section needs a name.');
    else if (seen.has(n)) out.push(`There are two sections called "${s.name.trim()}".`);
    else if (n === 'system' || n === 'totals') out.push(`"${s.name.trim()}" is kept by the app; choose another section name.`);
    seen.add(n);
  }
  if (sections.some((s) => s.fields.some((f) => !f.label.trim()))) out.push('Every field needs a name.');
  return [...new Set(out)];
}

const TYPE_WORD: Record<string, string> = {
  text: 'Text', textarea: 'Long text', email: 'Email', phone: 'Phone', url: 'Web address', integer: 'Number', currency: 'Amount',
  percent: 'Percent', quantity: 'Quantity', date: 'Date', datetime: 'Date & time', boolean: 'Yes / No', picklist: 'Picklist',
  lookup: 'Lookup', state: 'State', gstin: 'GSTIN', pan: 'PAN', address: 'Address',
};

/** Settings → Layouts: arrange a module's sections and fields, rename them and keep values unique. */
export function LayoutsPage() {
  const modules = useModules();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [module, setModule] = useState('LEAD');
  const [draft, setDraft] = useState<DraftSection[] | null>(null);
  const [saved, setSaved] = useState('');
  const [resetting, setResetting] = useState(false);
  const [newSection, setNewSection] = useState('');
  const drag = useRef<{ kind: 'field'; from: FieldRef } | { kind: 'section'; from: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const editor = useQuery({
    queryKey: ['admin-layout', module],
    queryFn: ({ signal }) => api<Editor>(`/admin/layouts/${module}`, { signal }),
  });
  const load = (e: Editor) => { const d = toDraft(e.sections); setDraft(d); setSaved(JSON.stringify(layoutBody(d))); };
  useEffect(() => { if (editor.data) load(editor.data); }, [editor.data]);

  const afterChange = async (e: Editor) => {
    queryClient.setQueryData(['admin-layout', module], e);
    await queryClient.invalidateQueries({ queryKey: ['meta'] });
    await queryClient.invalidateQueries({ queryKey: ['custom-fields'] });
    await queryClient.invalidateQueries({ queryKey: ['admin-custom-fields'] });
  };
  const save = useMutation({
    mutationFn: () => api<Editor>(`/admin/layouts/${module}`, { method: 'PUT', body: layoutBody(draft!) }),
    onSuccess: async (e) => { await afterChange(e); toast('Layout saved'); },
  });
  const reset = useMutation({
    mutationFn: () => api<Editor>(`/admin/layouts/${module}`, { method: 'DELETE' }),
    onSuccess: async (e) => { await afterChange(e); setResetting(false); toast('Layout reset'); },
  });

  const dirty = !!draft && JSON.stringify(layoutBody(draft)) !== saved;
  const problems = draft ? layoutProblems(draft) : [];
  const update = (fn: (d: DraftSection[]) => DraftSection[]) => setDraft((d) => (d ? fn(d) : d));
  const setField = (si: number, fi: number, patch: Partial<LayoutField>) =>
    update((d) => d.map((s, i) => (i !== si ? s : { ...s, fields: s.fields.map((f, j) => (j === fi ? { ...f, ...patch } : f)) })));

  const changeModule = (m: string) => {
    if (dirty && !window.confirm('Discard the changes to this layout?')) return;
    setDraft(null);
    save.reset();
    setModule(m);
  };

  // Drag and drop: a field onto a field (before it) or onto a section (at its end); a section onto a section.
  const onDragStart = (e: DragEvent, d: NonNullable<typeof drag.current>) => {
    drag.current = d;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', d.kind);
  };
  const allow = (id: string) => (e: DragEvent) => { if (drag.current) { e.preventDefault(); setOver(id); } };
  const dropOnField = (to: FieldRef) => (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    const d = drag.current;
    drag.current = null; setOver(null);
    if (d?.kind === 'field') update((s) => moveField(s, d.from, to));
  };
  const dropOnSection = (si: number) => (e: DragEvent) => {
    e.preventDefault();
    const d = drag.current;
    drag.current = null; setOver(null);
    if (d?.kind === 'field') update((s) => moveField(s, d.from, { section: si, index: s[si]!.fields.length }));
    if (d?.kind === 'section') update((s) => moveSection(s, d.from, si));
  };
  const endDrag = () => { drag.current = null; setOver(null); };

  const addSection = () => {
    const name = newSection.trim();
    if (!name) return;
    update((d) => [...d, { id: nextId(), name, fields: [] }]);
    setNewSection('');
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Layouts"
        icon={<LayoutTemplate />}
        description="Arrange each module's form and detail page: drag fields between sections, add and order sections, rename fields and keep a field's values unique."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setResetting(true)} disabled={!draft}><RotateCcw className="size-4" aria-hidden /> Reset to default</Button>
            <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => editor.data && load(editor.data)}>Discard</Button>
            <Button loading={save.isPending} disabled={!dirty || problems.length > 0} onClick={() => save.mutate()}>Save layout</Button>
          </div>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select aria-label="Module" className="w-56" value={module} onChange={(e) => changeModule(e.target.value)}>
          {(modules.data ?? []).map((m) => <option key={m.module} value={m.module}>{m.plural}</option>)}
        </Select>
        {dirty && <Badge tone="amber">Unsaved changes</Badge>}
      </div>

      <ErrorAlert error={editor.error ?? save.error} className="mb-4" />
      {problems.length > 0 && (
        <div role="alert" className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {problems.map((p) => <p key={p}>{p}</p>)}
        </div>
      )}

      {!draft ? <Card><div className="p-8 text-center"><Spinner label="Loading layout" /></div></Card> : (
        <div className="space-y-4">
          {draft.map((s, si) => (
            <Card key={s.id}
              className={cn('overflow-hidden transition', over === s.id && 'ring-2 ring-brand-400')}
              onDragOver={allow(s.id)} onDragLeave={() => setOver((o) => (o === s.id ? null : o))} onDrop={dropOnSection(si)}>
              <section aria-label={`Section ${s.name || si + 1}`}>
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-2">
                  <span draggable onDragStart={(e) => onDragStart(e, { kind: 'section', from: si })} onDragEnd={endDrag}
                    className="cursor-grab text-slate-400 hover:text-slate-600" title="Drag to reorder sections" aria-hidden>
                    <GripVertical className="size-4" />
                  </span>
                  <Input aria-label={`Section name ${si + 1}`} className="h-8 max-w-xs font-semibold" value={s.name}
                    onChange={(e) => update((d) => d.map((x, i) => (i === si ? { ...x, name: e.target.value } : x)))} />
                  <span className="text-xs text-slate-500">{s.fields.length} field{s.fields.length === 1 ? '' : 's'}</span>
                  <div className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="sm" aria-label={`Move section ${s.name} up`} disabled={si === 0} onClick={() => update((d) => moveSection(d, si, si - 1))}><ArrowUp className="size-4" /></Button>
                    <Button variant="ghost" size="sm" aria-label={`Move section ${s.name} down`} disabled={si === draft.length - 1} onClick={() => update((d) => moveSection(d, si, si + 1))}><ArrowDown className="size-4" /></Button>
                    <Button variant="ghost" size="sm" aria-label={`Delete section ${s.name}`} disabled={s.fields.length > 0 || draft.length === 1}
                      title={s.fields.length ? 'Move its fields out first' : undefined}
                      onClick={() => update((d) => d.filter((_, i) => i !== si))}><Trash2 className="size-4" /></Button>
                  </div>
                </div>
                {!s.fields.length ? (
                  <p className="px-4 py-6 text-center text-sm text-slate-500">Drag fields here.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {s.fields.map((f, fi) => {
                      const id = `${s.id}:${f.key}`;
                      return (
                        <li key={f.key} draggable onDragStart={(e) => onDragStart(e, { kind: 'field', from: { section: si, index: fi } })} onDragEnd={endDrag}
                          onDragOver={allow(id)} onDrop={dropOnField({ section: si, index: fi })}
                          className={cn('flex flex-wrap items-center gap-2 bg-white px-3 py-2', over === id && 'border-t-2 border-t-brand-500')}>
                          <GripVertical className="size-4 shrink-0 cursor-grab text-slate-300" aria-hidden />
                          <Input aria-label={`Name of ${f.defaultLabel}`} className="h-8 w-56" value={f.label} onChange={(e) => setField(si, fi, { label: e.target.value })} />
                          <span className="text-xs text-slate-500">{f.custom ? f.type.charAt(0) + f.type.slice(1).toLowerCase().replace('_', ' ') : TYPE_WORD[f.type] ?? f.type}</span>
                          {f.label.trim() !== f.defaultLabel && <span className="text-xs text-slate-400">was {f.defaultLabel}</span>}
                          {f.custom && <Badge tone="sky">Custom</Badge>}
                          {f.required && <Badge tone="slate">Required</Badge>}
                          <div className="ml-auto flex flex-wrap items-center gap-2">
                            <span title={f.canBeUnique ? 'No two records may have the same value' : 'Only text, email, phone, web address, GSTIN, PAN and number fields can be unique'}>
                              <Checkbox label="Unique" aria-label={`${f.label} must be unique`} className={cn('gap-1.5 text-xs', !f.canBeUnique && 'text-slate-400')}
                                checked={f.unique} disabled={!f.canBeUnique} onChange={(e) => setField(si, fi, { unique: e.target.checked })} />
                            </span>
                            <Select aria-label={`Section for ${f.label}`} className="h-8 w-40 py-0 text-xs" value={si}
                              onChange={(e) => { const to = Number(e.target.value); update((d) => moveField(d, { section: si, index: fi }, { section: to, index: d[to]!.fields.length })); }}>
                              {draft.map((x, i) => <option key={x.id} value={i}>{x.name || `Section ${i + 1}`}</option>)}
                            </Select>
                            <Button variant="ghost" size="sm" aria-label={`Move ${f.label} up`} disabled={fi === 0} onClick={() => update((d) => moveField(d, { section: si, index: fi }, { section: si, index: fi - 1 }))}><ArrowUp className="size-4" /></Button>
                            <Button variant="ghost" size="sm" aria-label={`Move ${f.label} down`} disabled={fi === s.fields.length - 1} onClick={() => update((d) => moveField(d, { section: si, index: fi }, { section: si, index: fi + 2 }))}><ArrowDown className="size-4" /></Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </Card>
          ))}
          <Card>
            <form className="flex flex-wrap items-center gap-2 p-3" onSubmit={(e) => { e.preventDefault(); addSection(); }}>
              <Input aria-label="New section name" placeholder="New section name" className="h-9 max-w-xs" value={newSection} onChange={(e) => setNewSection(e.target.value)} />
              <Button type="submit" variant="outline" disabled={!newSection.trim()}><Plus className="size-4" aria-hidden /> Add section</Button>
              <p className="text-xs text-slate-500">Record history and document totals keep their own place.</p>
            </form>
          </Card>
        </div>
      )}

      <Dialog open={resetting} onClose={() => setResetting(false)} title="Reset this layout?"
        footer={<><Button variant="outline" onClick={() => setResetting(false)}>Cancel</Button><Button variant="destructive" loading={reset.isPending} onClick={() => reset.mutate()}>Reset</Button></>}>
        <div className="space-y-3 px-5 py-4 text-sm text-slate-600">
          <p>Sections, field order, standard field names and unique standard fields go back to the app&apos;s default. Custom fields keep their names and unique setting.</p>
          <ErrorAlert error={reset.error} />
        </div>
      </Dialog>
    </div>
  );
}
