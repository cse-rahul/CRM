import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlignLeft, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Calendar, CalendarClock, Check, EyeOff, FolderPlus, GripVertical, Hash, IndianRupee, ChevronLeft, LayoutTemplate,
  Link, Link2, List, ListChecks, Lock, Mail, MoreHorizontal, Pencil, Percent, Phone, RotateCcw, Sigma, SquareCheck, Trash2, Type, Undo2,
} from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Checkbox, Dialog, ErrorAlert, Field, Input, Menu, MenuItem, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useModules } from '@/lib/meta';
import type { CustomFieldDefinition, CustomFieldType } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { AddFieldDialog } from './AddFieldDialog';

export interface LayoutField {
  key: string; label: string; defaultLabel: string; type: string; custom: boolean;
  required: boolean; unique: boolean; canBeUnique: boolean;
  /** Required by the app itself: stays required. */
  requiredLocked?: boolean;
  /** Can be marked required here (not for formulas). */
  canRequire?: boolean;
  /** Can be taken off the layout (into Unused items). */
  removable?: boolean;
  /** A field the system relies on (GST, links, pricing, stock, status…): renamed and moved, never removed. */
  system?: boolean;
  /** Custom fields: the definition's id and API name. */
  id?: string;
  apiName?: string;
  /** Picklists: the values offered, and how many records hold each value. */
  picklist?: Picklist;
}
export interface Picklist {
  values: string[];
  /** The app's own values (standard picklists), to restore. */
  defaults: string[] | null;
  /** Values the app relies on: they stay in the list. */
  keep: string[];
  /** False for picklists whose values the app sets (status, GST, billing). */
  editable: boolean;
  usage: { value: string; count: number }[];
  /** Other modules sharing this list (lead source, salutation). */
  sharedWith: string[];
}
/** A section from the server: its two columns (left, right), or one list to split into two. */
export interface LayoutSection { name: string; columns?: [LayoutField[], LayoutField[]]; fields?: LayoutField[] }
interface Editor { module: string; label: string; plural: string; sections: LayoutSection[]; unused?: LayoutField[] }
/** A section being edited: a stable id for React keys while its name changes, and its two columns top to bottom. */
export interface DraftSection { id: string; name: string; columns: [LayoutField[], LayoutField[]] }
/** A place on the layout: section, column (0 left, 1 right), position in the column. */
export interface FieldRef { section: number; column: 0 | 1; index: number }
interface Draft { sections: DraftSection[]; unused: LayoutField[] }

let seq = 0;
const nextId = () => `s${++seq}`;
/** The column a field joins when none is chosen: the shorter one, the left on a tie. */
export const shorterColumn = (s: Pick<DraftSection, 'columns'>): 0 | 1 => (s.columns[0].length <= s.columns[1].length ? 0 : 1);
const splitColumns = (fields: LayoutField[]): [LayoutField[], LayoutField[]] => {
  const c: [LayoutField[], LayoutField[]] = [[], []];
  for (const f of fields) c[shorterColumn({ columns: c })].push(f);
  return c;
};
export const toDraft = (sections: LayoutSection[]): DraftSection[] => sections.map((s) => ({
  id: nextId(), name: s.name, columns: s.columns ? [[...s.columns[0]], [...s.columns[1]]] : splitColumns(s.fields ?? []),
}));
/** A section's fields, left column first. */
export const fieldsOf = (s: DraftSection) => [...s.columns[0], ...s.columns[1]];
const clone = (sections: DraftSection[]) => sections.map((s) => ({ ...s, columns: [[...s.columns[0]], [...s.columns[1]]] as [LayoutField[], LayoutField[]] }));
/** Change or drop fields across every column. */
const mapFields = (sections: DraftSection[], fn: (f: LayoutField) => LayoutField | null): DraftSection[] =>
  sections.map((s) => ({ ...s, columns: [s.columns[0].map(fn).filter((f): f is LayoutField => !!f), s.columns[1].map(fn).filter((f): f is LayoutField => !!f)] }));

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

/**
 * Move a field to another place: before `to.index` in column `to.column` of section `to.section` (index = length
 * appends). Only the two columns involved change: the fields of every other column stay where they are.
 */
export function moveField(sections: DraftSection[], from: FieldRef, to: FieldRef): DraftSection[] {
  const next = clone(sections);
  const [field] = next[from.section]!.columns[from.column].splice(from.index, 1);
  if (!field) return sections;
  let index = to.index;
  if (from.section === to.section && from.column === to.column && from.index < to.index) index -= 1;
  const dest = next[to.section]!.columns[to.column];
  dest.splice(clamp(index, dest.length), 0, field);
  return next;
}

/** Put a field (new, or back from Unused items) at a place on the layout. */
export function insertField(sections: DraftSection[], field: LayoutField, to: FieldRef): DraftSection[] {
  const next = clone(sections);
  const dest = next[to.section]!.columns[to.column];
  dest.splice(clamp(to.index, dest.length), 0, field);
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

/** The request body: sections with their two columns of field keys, every field's name, the unique and required fields, the unused fields, picklist values. */
export function layoutBody(sections: DraftSection[], unused: LayoutField[] = []) {
  const placed = sections.flatMap(fieldsOf);
  const all = [...placed, ...unused];
  return {
    sections: sections.map((s) => ({ name: s.name.trim(), columns: [s.columns[0].map((f) => f.key), s.columns[1].map((f) => f.key)] as [string[], string[]] })),
    labels: Object.fromEntries(all.map((f) => [f.key, f.label.trim()])),
    unique: all.filter((f) => f.unique).map((f) => f.key),
    required: placed.filter((f) => f.required).map((f) => f.key),
    unused: unused.map((f) => f.key),
    picklists: Object.fromEntries(all.filter((f) => f.picklist?.editable).map((f) => [f.key, f.picklist!.values])),
  };
}

/** The saved request body without a field (deleted custom field). */
export function dropKey(body: ReturnType<typeof layoutBody>, key: string): ReturnType<typeof layoutBody> {
  const labels = { ...body.labels };
  delete labels[key];
  return {
    sections: body.sections.map((s) => ({ ...s, columns: [s.columns[0].filter((k) => k !== key), s.columns[1].filter((k) => k !== key)] as [string[], string[]] })),
    labels,
    unique: body.unique.filter((k) => k !== key),
    required: body.required.filter((k) => k !== key),
    unused: body.unused.filter((k) => k !== key),
    picklists: Object.fromEntries(Object.entries(body.picklists).filter(([k]) => k !== key)),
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
  if (sections.some((s) => fieldsOf(s).some((f) => !f.label.trim()))) out.push('Every field needs a name.');
  return [...new Set(out)];
}

const TYPE_WORD: Record<string, string> = {
  text: 'Text', textarea: 'Long text', email: 'Email', phone: 'Phone', url: 'Web address', integer: 'Number', currency: 'Amount',
  percent: 'Percent', quantity: 'Quantity', date: 'Date', datetime: 'Date & time', boolean: 'Yes / No', picklist: 'Picklist',
  lookup: 'Lookup', state: 'State', gstin: 'GSTIN', pan: 'PAN', address: 'Address',
  TEXT: 'Single line', TEXTAREA: 'Multi-line', EMAIL: 'Email', PHONE: 'Phone', PICKLIST: 'Pick list', MULTI_PICKLIST: 'Multi-select',
  DATE: 'Date', DATETIME: 'Date & time', NUMBER: 'Number', DECIMAL: 'Decimal', CURRENCY: 'Currency', BOOLEAN: 'Checkbox',
  URL: 'URL', LOOKUP: 'Lookup', FORMULA: 'Formula',
};
const UNIQUE_CUSTOM = new Set(['TEXT', 'EMAIL', 'PHONE', 'NUMBER', 'URL']);

/** The new-field palette: custom field types an admin drags onto the layout. */
const PALETTE: { type: CustomFieldType; label: string; icon: ReactNode }[] = [
  { type: 'TEXT', label: 'Single line', icon: <Type /> },
  { type: 'TEXTAREA', label: 'Multi-line', icon: <AlignLeft /> },
  { type: 'EMAIL', label: 'Email', icon: <Mail /> },
  { type: 'PHONE', label: 'Phone', icon: <Phone /> },
  { type: 'PICKLIST', label: 'Pick list', icon: <List /> },
  { type: 'MULTI_PICKLIST', label: 'Multi-select', icon: <ListChecks /> },
  { type: 'DATE', label: 'Date', icon: <Calendar /> },
  { type: 'DATETIME', label: 'Date/Time', icon: <CalendarClock /> },
  { type: 'NUMBER', label: 'Number', icon: <Hash /> },
  { type: 'DECIMAL', label: 'Decimal', icon: <Percent /> },
  { type: 'CURRENCY', label: 'Currency', icon: <IndianRupee /> },
  { type: 'BOOLEAN', label: 'Checkbox', icon: <SquareCheck /> },
  { type: 'URL', label: 'URL', icon: <Link /> },
  { type: 'LOOKUP', label: 'Lookup', icon: <Link2 /> },
  { type: 'FORMULA', label: 'Formula', icon: <Sigma /> },
];

type DragItem =
  | { kind: 'field'; from: FieldRef }
  | { kind: 'section'; from: number }
  | { kind: 'palette'; type: CustomFieldType }
  | { kind: 'unused'; key: string };

/** Settings → Modules and fields → a module: the layout builder. Add and delete fields, arrange sections and fields, mark them required or unique, take them off the layout. */
export function LayoutsPage() {
  const modules = useModules();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const module = useParams().module ?? 'LEAD';
  const [deleting, setDeleting] = useState<LayoutField | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState('');
  const [resetting, setResetting] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ type: CustomFieldType; to: FieldRef } | null>(null);
  const drag = useRef<DragItem | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const editor = useQuery({
    queryKey: ['admin-layout', module],
    queryFn: ({ signal }) => api<Editor>(`/admin/layouts/${module}`, { signal }),
  });
  const load = (e: Editor) => {
    const d = { sections: toDraft(e.sections), unused: [...(e.unused ?? [])] };
    setDraft(d);
    setSaved(JSON.stringify(layoutBody(d.sections, d.unused)));
  };
  useEffect(() => { if (editor.data) load(editor.data); }, [editor.data]);

  const afterChange = async (e: Editor) => {
    queryClient.setQueryData(['admin-layout', module], e);
    await queryClient.invalidateQueries({ queryKey: ['meta'] });
    await queryClient.invalidateQueries({ queryKey: ['custom-fields'] });
    await queryClient.invalidateQueries({ queryKey: ['admin-custom-fields'] });
  };
  const save = useMutation({
    mutationFn: () => api<Editor>(`/admin/layouts/${module}`, { method: 'PUT', body: layoutBody(draft!.sections, draft!.unused) }),
    onSuccess: async (e) => { await afterChange(e); toast('Layout saved'); },
  });
  const remove = useMutation({
    mutationFn: (f: LayoutField) => api(`/admin/custom-fields/${f.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, f) => {
      setDraft((d) => (d ? {
        sections: mapFields(d.sections, (x) => (x.key === f.key ? null : x)),
        unused: d.unused.filter((x) => x.key !== f.key),
      } : d));
      setSaved((prev) => JSON.stringify(dropKey(JSON.parse(prev), f.key)));
      setDeleting(null);
      toast(`${f.label} deleted`);
      await queryClient.invalidateQueries({ queryKey: ['meta'] });
      await queryClient.invalidateQueries({ queryKey: ['custom-fields'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-custom-fields'] });
    },
  });
  const reset = useMutation({
    mutationFn: () => api<Editor>(`/admin/layouts/${module}`, { method: 'DELETE' }),
    onSuccess: async (e) => { await afterChange(e); setResetting(false); toast('Layout reset'); },
  });

  const dirty = !!draft && JSON.stringify(layoutBody(draft.sections, draft.unused)) !== saved;
  const problems = draft ? layoutProblems(draft.sections) : [];
  const sections = draft?.sections ?? [];
  const setSections = (fn: (s: DraftSection[]) => DraftSection[]) => setDraft((d) => (d ? { ...d, sections: fn(d.sections) } : d));
  const findField = (key: string): FieldRef | null => {
    for (let si = 0; si < sections.length; si++) {
      for (const column of [0, 1] as const) {
        const index = sections[si]!.columns[column].findIndex((f) => f.key === key);
        if (index >= 0) return { section: si, column, index };
      }
    }
    return null;
  };
  const patchField = (key: string, patch: Partial<LayoutField>) =>
    setSections((d) => mapFields(d, (f) => (f.key === key ? { ...f, ...patch } : f)));

  /** Take a field off the layout, into Unused items. */
  const removeField = (key: string) => setDraft((d) => {
    if (!d) return d;
    const field = d.sections.flatMap(fieldsOf).find((f) => f.key === key);
    if (!field) return d;
    return { sections: mapFields(d.sections, (f) => (f.key === key ? null : f)), unused: [...d.unused, field] };
  });
  /** Bring a field back from Unused items. */
  const restoreField = (key: string, to?: FieldRef) => setDraft((d) => {
    if (!d || !d.sections.length) return d;
    const field = d.unused.find((f) => f.key === key);
    if (!field) return d;
    const first = d.sections[0]!;
    const at = to ?? { section: 0, column: shorterColumn(first), index: first.columns[shorterColumn(first)].length };
    return { sections: insertField(d.sections, field, at), unused: d.unused.filter((f) => f.key !== key) };
  });
  const addSection = () => {
    const taken = new Set(sections.map((s) => s.name.trim().toLowerCase()));
    let n = 1;
    while (taken.has(`new section${n === 1 ? '' : ` ${n}`}`)) n++;
    setSections((d) => [...d, { id: nextId(), name: `New section${n === 1 ? '' : ` ${n}`}`, columns: [[], []] }]);
  };
  /** The end of a section's shorter column: where a field goes when no column is chosen. */
  const endOf = (si: number): FieldRef => {
    const sec = sections[si];
    const column = sec ? shorterColumn(sec) : 0;
    return { section: si, column, index: sec?.columns[column].length ?? 0 };
  };
  /** Where a new field goes when its type is clicked, not dragged: the end of the last section. */
  const endOfLast = (): FieldRef => endOf(sections.length - 1);

  const created = (def: CustomFieldDefinition, to: FieldRef) => {
    const field: LayoutField = {
      key: `customFields.${def.apiName}`, label: def.label, defaultLabel: def.label, type: def.type, custom: true,
      required: def.required, unique: def.unique, canBeUnique: UNIQUE_CUSTOM.has(def.type),
      requiredLocked: false, canRequire: def.type !== 'FORMULA', removable: true, system: false, id: def.id, apiName: def.apiName,
      ...(def.type === 'PICKLIST' || def.type === 'MULTI_PICKLIST'
        ? { picklist: { values: def.options?.values ?? [], defaults: null, keep: [], editable: true, usage: [], sharedWith: [] } }
        : {}),
    };
    setSections((d) => insertField(d, field, { ...to, section: clamp(to.section, d.length - 1) }));
    toast(`${def.label} added: save the layout to keep it here`);
  };

  const changeModule = (m: string) => {
    if (dirty && !window.confirm('Discard the changes to this layout?')) return;
    setDraft(null);
    save.reset();
    navigate(`/settings/modules/${m}`);
  };

  // Drag and drop. Onto a field: before it, in its column. Onto a column's empty space: at its end. Onto a section's
  // edge: at the end of its shorter column. Onto Unused items: off the layout. Other columns never move.
  const onDragStart = (e: DragEvent, d: DragItem) => {
    e.stopPropagation();
    drag.current = d;
    e.dataTransfer.effectAllowed = d.kind === 'palette' ? 'copy' : 'move';
    e.dataTransfer.setData('text/plain', d.kind);
  };
  const allow = (id: string) => (e: DragEvent) => { if (drag.current) { e.preventDefault(); e.stopPropagation(); setOver(id); } };
  const take = (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); const d = drag.current; drag.current = null; setOver(null); return d; };
  const dropAt = (to: FieldRef, d: DragItem | null) => {
    if (!d) return;
    if (d.kind === 'field') setSections((s) => moveField(s, d.from, to));
    if (d.kind === 'unused') restoreField(d.key, to);
    if (d.kind === 'palette') setAdding({ type: d.type, to });
  };
  const dropOnField = (to: FieldRef) => (e: DragEvent) => dropAt(to, take(e));
  const dropOnSection = (si: number) => (e: DragEvent) => {
    const d = take(e);
    if (d?.kind === 'section') setSections((s) => moveSection(s, d.from, si));
    else dropAt(endOf(si), d);
  };
  const dropOnColumn = (si: number, column: 0 | 1) => (e: DragEvent) => {
    const d = take(e);
    if (d?.kind === 'section') setSections((s) => moveSection(s, d.from, si));
    else dropAt({ section: si, column, index: sections[si]?.columns[column].length ?? 0 }, d);
  };
  const dropOnUnused = (e: DragEvent) => {
    const d = take(e);
    if (d?.kind !== 'field') return;
    const f = sections[d.from.section]?.columns[d.from.column][d.from.index];
    if (!f) return;
    if (f.removable === false || f.required) toast(`${f.label} is ${f.system ? 'a system field' : 'required'}, so it stays on the layout`);
    else removeField(f.key);
  };
  const endDrag = () => { drag.current = null; setOver(null); };

  const editingRef = editing ? findField(editing) : null;
  const editingField = editingRef ? sections[editingRef.section]!.columns[editingRef.column][editingRef.index]! : null;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title={`${editor.data?.plural ?? modules.data?.find((m) => m.module === module)?.plural ?? ''} layout`}
        icon={<LayoutTemplate />}
        description="Drag new fields from the palette onto a column, move fields between columns and sections, mark them required or unique, and take the ones you don't use off the layout. Each section has a left and a right column: moving a field shifts only its own column. Fields with a lock are system fields: rename or move them, but they stay."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setResetting(true)} disabled={!draft}><RotateCcw className="size-4" aria-hidden /> Reset to default</Button>
            <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => editor.data && load(editor.data)}>Cancel</Button>
            <Button loading={save.isPending} disabled={!dirty || problems.length > 0} onClick={() => save.mutate()}>Save layout</Button>
          </div>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <RouterLink to="/settings/modules" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" aria-hidden /> All modules</RouterLink>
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

      {!draft ? <div className="rounded-xl border border-slate-200 bg-white p-8 text-center"><Spinner label="Loading layout" /></div> : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
          {/* Sidebar: new fields, new section, unused items */}
          <aside className="space-y-4 lg:sticky lg:top-4" aria-label="Layout tools">
            <div className="rounded-xl border border-slate-200 bg-white">
              <h2 className="border-b border-slate-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">New fields</h2>
              <ul className="grid grid-cols-2 gap-1.5 p-2">
                {PALETTE.map((p) => (
                  <li key={p.type}>
                    <button type="button" draggable onDragStart={(e) => onDragStart(e, { kind: 'palette', type: p.type })} onDragEnd={endDrag}
                      onClick={() => setAdding({ type: p.type, to: endOfLast() })} aria-label={`New ${p.label} field`}
                      title="Drag onto a section, or click to add at the end"
                      className="flex w-full cursor-grab items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-left text-xs text-slate-700 hover:border-brand-300 hover:bg-brand-50 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-slate-400">
                      {p.icon}<span className="truncate">{p.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="border-t border-slate-100 p-2">
                <Button variant="outline" size="sm" className="w-full" onClick={addSection}><FolderPlus className="size-4" aria-hidden /> New section</Button>
              </div>
            </div>

            <section aria-label="Unused items" onDragOver={allow('unused')} onDragLeave={() => setOver((o) => (o === 'unused' ? null : o))} onDrop={dropOnUnused}
              className={cn('rounded-xl border border-slate-200 bg-white transition', over === 'unused' && 'ring-2 ring-brand-400')}>
              <h2 className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Unused items <span className="rounded-full bg-slate-100 px-1.5 text-[11px] text-slate-600">{draft.unused.length}</span>
              </h2>
              {!draft.unused.length ? (
                <p className="px-3 py-4 text-center text-xs text-slate-500">Drag a field here to take it off the layout.</p>
              ) : (
                <ul className="space-y-1 p-2">
                  {draft.unused.map((f) => (
                    <li key={f.key} draggable onDragStart={(e) => onDragStart(e, { kind: 'unused', key: f.key })} onDragEnd={endDrag}
                      className="flex cursor-grab items-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-xs text-slate-600">
                      <GripVertical className="size-3.5 shrink-0 text-slate-300" aria-hidden />
                      <span className="flex-1 truncate">{f.label}</span>
                      <button type="button" className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={`Add ${f.label} back`} title="Add back to the layout" onClick={() => restoreField(f.key)}>
                        <Undo2 className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <p className="px-1 text-xs text-slate-500">Record history and document totals keep their own place.</p>
          </aside>

          {/* Canvas */}
          <div className="space-y-4 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200">
            {sections.map((s, si) => (
              <section key={s.id} aria-label={`Section ${s.name || si + 1}`}
                onDragOver={allow(s.id)} onDragLeave={() => setOver((o) => (o === s.id ? null : o))} onDrop={dropOnSection(si)}
                className={cn('rounded-xl border-2 border-dashed bg-white p-3 transition', over === s.id ? 'border-brand-400 bg-brand-50/40' : 'border-slate-300')}>
                <div className="mb-3 flex items-center gap-2">
                  <span draggable onDragStart={(e) => onDragStart(e, { kind: 'section', from: si })} onDragEnd={endDrag}
                    className="cursor-grab text-slate-400 hover:text-slate-600" title="Drag to reorder sections" aria-hidden>
                    <GripVertical className="size-4" />
                  </span>
                  <input aria-label={`Section name ${si + 1}`} value={s.name}
                    onChange={(e) => setSections((d) => d.map((x, i) => (i === si ? { ...x, name: e.target.value } : x)))}
                    className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-semibold text-slate-800 hover:border-slate-200 focus:border-brand-400 focus:outline-none" />
                  <span className="text-xs text-slate-500">{fieldsOf(s).length} field{fieldsOf(s).length === 1 ? '' : 's'}</span>
                  <Button variant="ghost" size="sm" aria-label={`Move section ${s.name} up`} disabled={si === 0} onClick={() => setSections((d) => moveSection(d, si, si - 1))}><ArrowUp className="size-4" /></Button>
                  <Button variant="ghost" size="sm" aria-label={`Move section ${s.name} down`} disabled={si === sections.length - 1} onClick={() => setSections((d) => moveSection(d, si, si + 1))}><ArrowDown className="size-4" /></Button>
                  <Button variant="ghost" size="sm" aria-label={`Delete section ${s.name}`} disabled={fieldsOf(s).length > 0 || sections.length === 1}
                    title={fieldsOf(s).length ? 'Move its fields out first' : undefined}
                    onClick={() => setSections((d) => d.filter((_, i) => i !== si))}><Trash2 className="size-4" /></Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {s.columns.map((col, c) => {
                    const ci = c as 0 | 1;
                    const zone = `${s.id}:c${ci}`;
                    return (
                      <ul key={ci} aria-label={`${s.name || `Section ${si + 1}`} ${ci === 0 ? 'left' : 'right'} column`}
                        onDragOver={allow(zone)} onDrop={dropOnColumn(si, ci)}
                        className={cn('flex min-h-16 flex-col gap-2 rounded-lg p-1 transition', over === zone && 'bg-brand-50 ring-2 ring-brand-300 ring-dashed')}>
                        {col.map((f, fi) => {
                          const id = `${s.id}:${f.key}`;
                          const here: FieldRef = { section: si, column: ci, index: fi };
                          const canRemove = f.removable !== false && !f.required;
                          return (
                        <li key={f.key} draggable onDragStart={(e) => onDragStart(e, { kind: 'field', from: here })} onDragEnd={endDrag}
                          onDragOver={allow(id)} onDrop={dropOnField(here)} aria-label={f.label}
                          className={cn('group relative flex min-w-0 cursor-grab items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 shadow-xs hover:border-slate-300',
                            f.required && 'border-l-4 border-l-red-500')}>
                          {over === id && <span className="pointer-events-none absolute inset-x-0 -top-1.5 h-0.5 rounded bg-brand-500" aria-hidden />}
                          <GripVertical className="size-4 shrink-0 text-slate-300 group-hover:text-slate-400" aria-hidden />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-800">
                              {f.label || <span className="text-red-600">(no name)</span>}
                              {f.required && <span className="ml-0.5 text-red-600" aria-hidden>*</span>}
                            </p>
                            <p className="truncate text-xs text-slate-500">
                              {TYPE_WORD[f.type] ?? f.type}
                              {f.label.trim() !== f.defaultLabel && <> · was {f.defaultLabel}</>}
                            </p>
                          </div>
                          {f.picklist && <span className="text-xs text-slate-400" title="Picklist values">{f.picklist.values.length} values</span>}
                          {f.custom && <Badge tone="sky">Custom</Badge>}
                          {f.unique && <Badge tone="slate">Unique</Badge>}
                          {f.system && <span title="System field: it can be renamed and moved, not removed"><Lock className="size-3.5 text-slate-400" aria-label="System field" /></span>}
                          <Menu button={(toggle) => (
                            <button type="button" onClick={toggle} aria-label={`Options for ${f.label}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                              <MoreHorizontal className="size-4" />
                            </button>
                          )}>
                            {(close) => (
                              <>
                                {f.requiredLocked ? (
                                  <p className="flex items-center gap-2.5 px-2.5 py-2 text-sm text-slate-400"><Lock className="size-4" /> Always required</p>
                                ) : f.canRequire !== false && (
                                  <MenuItem icon={f.required ? <Check /> : <span className="size-4" />} onClick={() => { patchField(f.key, { required: !f.required }); close(); }}>Mark as required</MenuItem>
                                )}
                                {f.canBeUnique && (
                                  <MenuItem icon={f.unique ? <Check /> : <span className="size-4" />} onClick={() => { patchField(f.key, { unique: !f.unique }); close(); }}>Do not allow duplicate values</MenuItem>
                                )}
                                <MenuItem icon={<Pencil />} onClick={() => { setEditing(f.key); close(); }}>Edit properties</MenuItem>
                                {f.picklist && <MenuItem icon={<List />} onClick={() => { setEditing(f.key); close(); }}>{f.picklist.editable ? 'Edit picklist values' : 'View picklist values'}</MenuItem>}
                                {fi > 0 && <MenuItem icon={<ArrowUp />} onClick={() => { setSections((d) => moveField(d, here, { ...here, index: fi - 1 })); close(); }}>Move up</MenuItem>}
                                {fi < col.length - 1 && <MenuItem icon={<ArrowDown />} onClick={() => { setSections((d) => moveField(d, here, { ...here, index: fi + 2 })); close(); }}>Move down</MenuItem>}
                                <MenuItem icon={ci === 0 ? <ArrowRight /> : <ArrowLeft />} onClick={() => { setSections((d) => moveField(d, here, { section: si, column: ci === 0 ? 1 : 0, index: fi })); close(); }}>
                                  {ci === 0 ? 'Move to right column' : 'Move to left column'}
                                </MenuItem>
                                {canRemove ? (
                                  <MenuItem icon={<EyeOff />} onClick={() => { removeField(f.key); close(); }}>Remove from layout</MenuItem>
                                ) : (
                                  <p className="flex items-center gap-2.5 px-2.5 py-2 text-xs text-slate-400"><EyeOff className="size-4" /> {f.system ? 'System field: stays on the layout' : 'Required fields stay on the layout'}</p>
                                )}
                                {f.custom && f.id && (
                                  <MenuItem danger icon={<Trash2 />} onClick={() => { remove.reset(); setDeleting(f); close(); }}>Delete field</MenuItem>
                                )}
                              </>
                            )}
                          </Menu>
                        </li>
                          );
                        })}
                        {!col.length && <li className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-400">Drop fields here</li>}
                      </ul>
                    );
                  })}
                </div>
              </section>
            ))}
            <button type="button" onClick={addSection}
              className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 py-3 text-sm font-medium text-slate-500 hover:border-brand-400 hover:text-brand-700">
              <FolderPlus className="size-4" aria-hidden /> Add section
            </button>
          </div>
        </div>
      )}

      {editingField && editingRef && (
        <FieldProperties key={editingField.key} field={editingField} section={editingRef.section} sections={sections}
          onClose={() => setEditing(null)}
          onApply={(patch, section) => {
            patchField(editingField.key, patch);
            if (section !== editingRef.section) setSections((d) => moveField(d, editingRef, { section, column: shorterColumn(d[section]!), index: d[section]!.columns[shorterColumn(d[section]!)].length }));
            setEditing(null);
          }} />
      )}

      {adding && (
        <AddFieldDialog key={`${adding.type}:${adding.to.section}:${adding.to.index}`} module={module} open initialType={adding.type}
          onClose={() => setAdding(null)} onCreated={(def) => created(def, adding.to)} />
      )}

      <Dialog open={!!deleting} onClose={() => setDeleting(null)} title={`Delete ${deleting?.label ?? 'field'}?`}
        footer={<><Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting)}>Delete field</Button></>}>
        <div className="space-y-3 px-5 py-4 text-sm text-slate-600">
          <p><strong>{deleting?.label}</strong> disappears from forms, lists, filters and the API straight away. Stored values are kept, but the API name <code className="font-mono">{deleting?.apiName}</code> cannot be reused.</p>
          <ErrorAlert error={remove.error} />
        </div>
      </Dialog>

      <Dialog open={resetting} onClose={() => setResetting(false)} title="Reset this layout?"
        footer={<><Button variant="outline" onClick={() => setResetting(false)}>Cancel</Button><Button variant="destructive" loading={reset.isPending} onClick={() => reset.mutate()}>Reset</Button></>}>
        <div className="space-y-3 px-5 py-4 text-sm text-slate-600">
          <p>Sections, field order, standard field names, required and unique standard fields and unused items go back to the app&apos;s default. Custom fields keep their names, required and unique settings.</p>
          <ErrorAlert error={reset.error} />
        </div>
      </Dialog>
    </div>
  );
}

/** Edit properties: the field's name, its section, required and unique. */
function FieldProperties({ field, section, sections, onClose, onApply }: {
  field: LayoutField; section: number; sections: DraftSection[];
  onClose: () => void; onApply: (patch: Partial<LayoutField>, section: number) => void;
}) {
  const [label, setLabel] = useState(field.label);
  const [to, setTo] = useState(section);
  const [required, setRequired] = useState(field.required);
  const [unique, setUnique] = useState(field.unique);
  const [values, setValues] = useState(field.picklist?.values ?? []);
  const ready = !!label.trim() && (!field.picklist || values.length > 0);
  const apply = () => { if (ready) onApply({ label, required, unique, ...(field.picklist ? { picklist: { ...field.picklist, values } } : {}) }, to); };
  return (
    <Dialog open onClose={onClose} title={`Edit properties: ${field.defaultLabel}`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!ready} onClick={apply}>Done</Button></>}>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); apply(); }}>
        <Field label="Field name" hint={label.trim() !== field.defaultLabel ? `Default name: ${field.defaultLabel}` : undefined}>
          {(p) => <Input {...p} aria-label={`Name of ${field.defaultLabel}`} value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />}
        </Field>
        <p className="text-xs text-slate-500">API name: <code className="font-mono text-slate-700">{field.apiName ?? field.key}</code>{field.system && ' · System field'}{field.custom && ' · Custom field'}</p>
        <Field label="Section">
          {(p) => <Select {...p} aria-label={`Section for ${field.label}`} value={to} onChange={(e) => setTo(Number(e.target.value))}>
            {sections.map((x, i) => <option key={x.id} value={i}>{x.name || `Section ${i + 1}`}</option>)}
          </Select>}
        </Field>
        <div className="space-y-2">
          <Checkbox label="Mark as required" checked={field.requiredLocked || required}
            disabled={field.requiredLocked || field.canRequire === false} onChange={(e) => setRequired(e.target.checked)} />
          {field.canBeUnique && <Checkbox label="Do not allow duplicate values" checked={unique} onChange={(e) => setUnique(e.target.checked)} />}
        </div>
        {field.picklist && <PicklistEditor picklist={field.picklist} values={values} onChange={setValues} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** A picklist's values: add, remove and order them. Removing a value never changes records: they keep it. */
export function PicklistEditor({ picklist, values, onChange }: { picklist: Picklist; values: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const count = (v: string) => picklist.usage.find((u) => u.value === v)?.count ?? 0;
  const inUseOff = picklist.usage.filter((u) => u.count > 0 && !values.includes(u.value));
  const clash = values.some((v) => v.toLowerCase() === draft.trim().toLowerCase());
  const add = (v: string) => { const t = v.trim(); if (t && t.length <= 100 && !values.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...values, t]); };
  const move = (i: number, by: number) => { const next = [...values]; const [x] = next.splice(i, 1); next.splice(i + by, 0, x!); onChange(next); };

  if (!picklist.editable) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-slate-700">Picklist values</p>
        <ul className="flex flex-wrap gap-1.5">{values.map((v) => <li key={v}><Badge tone="slate">{v}</Badge></li>)}</ul>
        <p className="flex items-center gap-1.5 text-xs text-slate-500"><Lock className="size-3.5" aria-hidden /> The app works with these values (status, GST, billing), so they cannot change.</p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-700">Picklist values</p>
        {picklist.defaults && values.join('\u0000') !== picklist.defaults.join('\u0000') && (
          <Button variant="link" size="sm" onClick={() => onChange([...picklist.defaults!])}>Restore the app&apos;s values</Button>
        )}
      </div>
      {picklist.sharedWith.length > 0 && <p className="text-xs text-slate-500">Shared with {picklist.sharedWith.join(' and ')}: changes apply there too.</p>}
      <ul aria-label="Picklist values" className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {values.map((v, i) => {
          const kept = picklist.keep.includes(v);
          const n = count(v);
          return (
            <li key={v} className="flex items-center gap-2 px-2.5 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-slate-800">{v}</span>
              {n > 0 && <span className="text-xs text-slate-500">{n} record{n === 1 ? '' : 's'}</span>}
              <button type="button" aria-label={`Move ${v} up`} disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
              <button type="button" aria-label={`Move ${v} down`} disabled={i === values.length - 1} onClick={() => move(i, 1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
              {kept ? (
                <span title="The app uses this value, so it stays" className="p-0.5"><Lock className="size-3.5 text-slate-400" aria-label={`${v} is used by the app`} /></span>
              ) : (
                <button type="button" aria-label={`Remove ${v}`} disabled={values.length === 1} onClick={() => onChange(values.filter((x) => x !== v))}
                  className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"><Trash2 className="size-3.5" /></button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex gap-2">
        <Input aria-label="New value" placeholder="New value" className="h-8" value={draft} maxLength={100} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!clash) { add(draft); setDraft(''); } } }} />
        <Button variant="outline" size="sm" disabled={!draft.trim() || clash} onClick={() => { add(draft); setDraft(''); }}>Add value</Button>
      </div>
      {clash && draft.trim() && <p className="text-xs text-amber-700">"{draft.trim()}" is already in the list.</p>}
      {inUseOff.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <p className="mb-1 font-medium">Not in the list, but still on records</p>
          <ul className="space-y-1">
            {inUseOff.map((u) => (
              <li key={u.value} className="flex items-center gap-2">
                <span className="flex-1">{u.value}: kept on {u.count} record{u.count === 1 ? '' : 's'}</span>
                <Button variant="link" size="sm" onClick={() => add(u.value)}>Add back</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-slate-500">Removing a value never changes records: the ones that have it keep it, but new choices won&apos;t offer it.</p>
    </div>
  );
}
