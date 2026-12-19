import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Columns3, GripVertical, Plus, RotateCcw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Badge, Button, ErrorAlert, Input } from '@/components/ui';
import { useToast } from '@/components/Toast';
import { api } from '@/lib/api';
import type { ModuleMeta } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface Column { key: string; label: string; sortable: boolean }
export interface ListColumns {
  columns: string[];
  source: 'user' | 'org' | 'system';
  defaultColumns: string[];
  hasOrgDefault: boolean;
  canManageDefault: boolean;
}

export const MAX_COLUMNS = 30;

/** Every column a list can show for the fields the caller may see: one-line standard fields, then custom fields. */
export function allColumns(meta: ModuleMeta): Column[] {
  return [
    ...meta.fields.filter((f) => f.type !== 'textarea' && f.type !== 'address').map((f) => ({ key: f.name, label: f.label, sortable: f.sortable })),
    ...meta.customFields.map((c) => ({ key: `customFields.${c.apiName}`, label: c.label, sortable: false })),
  ];
}

/** Move one item to another place in a list. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

const builtIn = (meta: ModuleMeta) => meta.fields.filter((f) => f.list).map((f) => f.name);
const legacyKey = (module: string) => `crm.columns.${module}`;
const url = (meta: ModuleMeta) => `/meta/modules/${meta.module}/list-columns`;

/**
 * The columns a list shows, in order: the user's own choice, else the organisation's default, else the module's
 * built-in list fields. Kept on the server so they follow the user to every device. A choice this browser kept
 * from before is moved to the server once.
 */
export function useListColumns(meta: ModuleMeta) {
  const qc = useQueryClient();
  const key = ['list-columns', meta.module];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => api<ListColumns>(url(meta), { signal }) });
  const known = useMemo(() => allColumns(meta), [meta]);
  const migrated = useRef(false);

  useEffect(() => {
    if (!query.data || migrated.current) return;
    migrated.current = true;
    const saved = localStorage.getItem(legacyKey(meta.module));
    if (!saved) return;
    localStorage.removeItem(legacyKey(meta.module));
    if (query.data.source === 'user') return;
    try {
      const keys = (JSON.parse(saved) as string[]).filter((k) => known.some((c) => c.key === k)).slice(0, MAX_COLUMNS);
      if (keys.length) void api<ListColumns>(url(meta), { method: 'PUT', body: { columns: keys } }).then((d) => qc.setQueryData(key, d), () => undefined);
    } catch { /* an unreadable old choice is dropped */ }
  }, [query.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = query.data?.columns ?? builtIn(meta);
  // Only columns for fields this profile may see, in the chosen order.
  const byKey = new Map(known.map((c) => [c.key, c]));
  const columns = chosen.map((k) => byKey.get(k)).filter((c): c is Column => !!c);
  return { columns: columns.length ? columns : known.slice(0, 1), data: query.data, error: query.error };
}

/**
 * Pick the list's columns and drag them into order. "Save" keeps them for the user; those who manage settings can
 * also save them as everyone's default, or clear that default.
 */
export function ColumnChooser({ meta, data }: { meta: ModuleMeta; data: ListColumns | undefined }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const known = useMemo(() => allColumns(meta), [meta]);
  const byKey = useMemo(() => new Map(known.map((c) => [c.key, c])), [known]);
  const current = useMemo(() => (data?.columns ?? builtIn(meta)).filter((k) => byKey.has(k)), [data, meta, byKey]);
  const [draft, setDraft] = useState<string[]>(current);
  const [search, setSearch] = useState('');
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  useEffect(() => { if (open) { setDraft(current); setSearch(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const change = useMutation({
    mutationFn: (a: { kind: 'save' | 'reset'; scope: 'me' | 'org' }) => a.kind === 'save'
      ? api<ListColumns>(url(meta), { method: 'PUT', body: { columns: draft, scope: a.scope } })
      : api<ListColumns>(url(meta), { method: 'DELETE', query: { scope: a.scope } }),
    onSuccess: (d, a) => {
      qc.setQueryData(['list-columns', meta.module], d);
      setDraft(d.columns.filter((k) => byKey.has(k)));
      toast(a.kind === 'save'
        ? (a.scope === 'org' ? 'Default columns saved for everyone' : 'Columns saved')
        : (a.scope === 'org' ? 'Everyone’s default is back to the built-in columns' : 'Columns are back to the default'));
      if (a.kind === 'save' && a.scope === 'me') setOpen(false);
    },
  });

  const hidden = known.filter((c) => !draft.includes(c.key) && c.label.toLowerCase().includes(search.trim().toLowerCase()));
  const dirty = draft.join() !== current.join();
  const full = draft.length >= MAX_COLUMNS;

  const onDragStart = (e: DragEvent, i: number) => {
    setDragFrom(i);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draft[i]!);
  };
  const onDragOver = (e: DragEvent, i: number) => {
    if (dragFrom === null) return;
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // Above or below the middle of the row it is over.
    setDropAt(box.height && e.clientY > box.top + box.height / 2 ? i + 1 : i);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (dragFrom !== null && dropAt !== null) setDraft((d) => moveItem(d, dragFrom, dropAt > dragFrom ? dropAt - 1 : dropAt));
    endDrag();
  };
  const endDrag = () => { setDragFrom(null); setDropAt(null); };

  const sourceLabel = data?.source === 'user' ? 'Your own columns' : data?.source === 'org' ? 'Organisation default' : 'Built-in default';

  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}><Columns3 className="size-4" /> Columns</Button>
      {open && (
        <div role="dialog" aria-label="Manage columns" className="absolute right-0 z-30 mt-1 flex max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
            <div>
              <p className="text-sm font-medium text-slate-900">Manage columns</p>
              <p className="text-[11px] text-slate-500">Drag to set the order, left to right.</p>
            </div>
            <Badge tone={data?.source === 'user' ? 'sky' : 'slate'}>{sourceLabel}</Badge>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <p className="px-3 pt-2 text-[11px] font-medium tracking-wide text-slate-500 uppercase">Shown ({draft.length})</p>
            <ol aria-label="Shown columns" className="space-y-0.5 px-2 py-1" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropAt(null); }}>
              {draft.map((k, i) => {
                const label = byKey.get(k)?.label ?? k;
                return (
                  <li key={k} draggable onDragStart={(e) => onDragStart(e, i)} onDragOver={(e) => onDragOver(e, i)} onDrop={onDrop} onDragEnd={endDrag}
                    className={cn('group relative flex cursor-grab items-center gap-1.5 rounded-md border border-transparent bg-white px-1.5 py-1 text-sm text-slate-700 hover:border-slate-200 hover:bg-slate-50 active:cursor-grabbing',
                      dragFrom === i && 'opacity-40',
                      dropAt === i && dragFrom !== null && 'before:absolute before:inset-x-1 before:-top-0.5 before:h-0.5 before:rounded before:bg-brand-500',
                      dropAt === i + 1 && i === draft.length - 1 && dragFrom !== null && 'after:absolute after:inset-x-1 after:-bottom-0.5 after:h-0.5 after:rounded after:bg-brand-500')}>
                    <GripVertical className="size-3.5 shrink-0 text-slate-300" aria-hidden />
                    <span className="w-5 shrink-0 text-right text-[11px] text-slate-400 tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <span className="flex transition-opacity can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:group-focus-within:opacity-100">
                      <button type="button" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => setDraft((d) => moveItem(d, i, i - 1))}
                        className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:invisible"><ArrowUp className="size-3.5" /></button>
                      <button type="button" aria-label={`Move ${label} down`} disabled={i === draft.length - 1} onClick={() => setDraft((d) => moveItem(d, i, i + 1))}
                        className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:invisible"><ArrowDown className="size-3.5" /></button>
                      <button type="button" aria-label={`Hide ${label}`} disabled={draft.length === 1} onClick={() => setDraft((d) => d.filter((x) => x !== k))}
                        className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:invisible"><X className="size-3.5" /></button>
                    </span>
                  </li>
                );
              })}
            </ol>

            <p className="border-t border-slate-100 px-3 pt-2 text-[11px] font-medium tracking-wide text-slate-500 uppercase">Hidden</p>
            <div className="relative px-3 py-1.5">
              <Search className="pointer-events-none absolute top-1/2 left-5 size-3.5 -translate-y-1/2 text-slate-400" aria-hidden />
              <Input aria-label="Find a column" placeholder="Find a column" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 pl-7 text-xs" />
            </div>
            <ul aria-label="Hidden columns" className="space-y-0.5 px-2 pb-2">
              {hidden.map((c) => (
                <li key={c.key}>
                  <button type="button" disabled={full} onClick={() => setDraft((d) => [...d, c.key])} aria-label={`Show ${c.label}`}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-slate-600 hover:bg-brand-50 hover:text-brand-800 disabled:cursor-not-allowed disabled:opacity-50">
                    <Plus className="size-3.5 shrink-0 text-slate-400" aria-hidden /> <span className="truncate">{c.label}</span>
                  </button>
                </li>
              ))}
              {!hidden.length && <li className="px-1.5 py-1 text-xs text-slate-400">{search ? 'No column matches' : 'Every column is shown'}</li>}
            </ul>
            {full && <p className="px-3 pb-2 text-[11px] text-amber-700">At most {MAX_COLUMNS} columns.</p>}
          </div>

          <ErrorAlert error={change.error} className="mx-3 mb-2" />
          <div className="space-y-2 border-t border-slate-100 px-3 py-2.5">
            <div className="flex items-center gap-2">
              {data?.source === 'user' && (
                <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-xs text-brand-700 hover:underline disabled:opacity-50" disabled={change.isPending}
                  onClick={() => change.mutate({ kind: 'reset', scope: 'me' })}>
                  <RotateCcw className="size-3" /> Use the default
                </button>
              )}
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="sm" disabled={!dirty || !draft.length} loading={change.isPending && change.variables?.scope === 'me' && change.variables.kind === 'save'}
                onClick={() => change.mutate({ kind: 'save', scope: 'me' })}>Save</Button>
            </div>
            {data?.canManageDefault && (
              <div className="flex flex-wrap items-center gap-2 border-t border-dashed border-slate-200 pt-2 text-xs">
                <span className="text-slate-500">For everyone:</span>
                <Button size="xs" variant="outline" disabled={change.isPending || !draft.length} onClick={() => change.mutate({ kind: 'save', scope: 'org' })}>
                  Save as default
                </Button>
                {data.hasOrgDefault && (
                  <Button size="xs" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ kind: 'reset', scope: 'org' })}>Clear default</Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
