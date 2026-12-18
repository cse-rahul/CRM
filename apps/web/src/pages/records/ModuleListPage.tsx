import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Columns3, Filter, KanbanSquare, List, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MODULE_ICONS } from '@/components/AppShell';
import { BulkDeleteButton } from '@/components/records/BulkDelete';
import { FilterPanel } from '@/components/records/FilterPanel';
import { KanbanBoard } from '@/components/records/KanbanBoard';
import { Badge, Button, Checkbox, EmptyState, ErrorAlert, PageSkeleton, Segmented, Select, Spinner } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCustom, recordTitle, renderValue, STATUS_FIELDS, statusTone } from '@/lib/fields';
import { useModuleByPath, useModuleMeta } from '@/lib/meta';
import type { FilterCondition, ListPage, ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

interface Column { key: string; label: string; sortable: boolean }

/** Built-in views, as Zoho's list tabs: each is a preset filter. */
function views(meta: ModuleMeta, userId: string | undefined) {
  const week = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const list: { id: string; label: string; filter: FilterCondition[] }[] = [
    { id: 'all', label: `All ${meta.plural}`, filter: [] },
    { id: 'mine', label: `My ${meta.plural}`, filter: userId ? [{ field: 'ownerId', op: 'eq', value: userId }] : [] },
    { id: 'recent', label: 'Created this week', filter: [{ field: 'createdAt', op: 'gte', value: week }] },
    { id: 'modified', label: 'Modified this week', filter: [{ field: 'updatedAt', op: 'gte', value: week }] },
  ];
  if (meta.module === 'LEAD') list.splice(2, 0, { id: 'open', label: 'Open leads', filter: [{ field: 'leadStatus', op: 'in', value: ['New', 'Attempted to Contact', 'Contacted', 'Contact in Future', 'Pre-Qualified'] }] });
  if (meta.module === 'INVOICE') list.splice(2, 0, { id: 'drafts', label: 'Draft invoices', filter: [{ field: 'status', op: 'eq', value: 'Draft' }] });
  return list;
}

function allColumns(meta: ModuleMeta): Column[] {
  return [
    ...meta.fields.filter((f) => f.type !== 'textarea' && f.type !== 'address').map((f) => ({ key: f.name, label: f.label, sortable: f.sortable })),
    ...meta.customFields.map((c) => ({ key: `customFields.${c.apiName}`, label: c.label, sortable: false })),
  ];
}

const storageKey = (module: string) => `crm.columns.${module}`;

function useColumns(meta: ModuleMeta | undefined) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  useEffect(() => {
    if (!meta) return;
    const saved = localStorage.getItem(storageKey(meta.module));
    const known = new Set(allColumns(meta).map((c) => c.key));
    const parsed = saved ? (JSON.parse(saved) as string[]).filter((k) => known.has(k)) : null;
    setChosen(parsed?.length ? parsed : meta.fields.filter((f) => f.list).map((f) => f.name));
  }, [meta]);
  const save = (keys: string[]) => {
    setChosen(keys);
    if (meta) localStorage.setItem(storageKey(meta.module), JSON.stringify(keys));
  };
  const reset = () => {
    if (!meta) return;
    localStorage.removeItem(storageKey(meta.module));
    setChosen(meta.fields.filter((f) => f.list).map((f) => f.name));
  };
  return { chosen: chosen ?? [], save, reset };
}

function ColumnChooser({ meta, chosen, onChange, onReset }: { meta: ModuleMeta; chosen: string[]; onChange: (k: string[]) => void; onReset: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}><Columns3 className="size-4" /> Columns</Button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-64 rounded-md border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <p className="text-sm font-medium text-slate-900">Columns</p>
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-xs text-brand-700 hover:underline" onClick={onReset}>
              <RotateCcw className="size-3" /> Default
            </button>
          </div>
          <div className="max-h-80 space-y-1.5 overflow-y-auto p-3">
            {allColumns(meta).map((c) => (
              <Checkbox key={c.key} label={c.label} checked={chosen.includes(c.key)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, c.key] : chosen.filter((k) => k !== c.key))} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function parseFilter(raw: string | null): FilterCondition[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as FilterCondition[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function ModuleListPage() {
  const { modulePath } = useParams();
  const summary = useModuleByPath(modulePath);
  const meta = useModuleMeta(summary.data?.module);
  if (summary.known && !summary.data) return <NotFoundPage />;
  if (!meta.data) return meta.error ? <div className="p-6"><ErrorAlert error={meta.error} /></div> : <PageSkeleton />;
  return <ListView key={meta.data.module} meta={meta.data} />;
}

function ListView({ meta }: { meta: ModuleMeta }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const viewList = useMemo(() => views(meta, user?.id), [meta, user?.id]);
  const viewId = params.get('view') ?? 'all';
  const view = viewList.find((v) => v.id === viewId) ?? viewList[0]!;
  const filter = parseFilter(params.get('filter'));
  const sort = params.get('sort') ?? meta.defaultSort;
  const pageSize = Number(params.get('size') ?? 50);
  const page = Math.max(1, Number(params.get('page') ?? 1));
  const mode = meta.features.kanban && params.get('mode') === 'kanban' ? 'kanban' : 'list';
  const [showFilters, setShowFilters] = useState(() => !!params.get('filter'));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const columns = useColumns(meta);
  const Icon = MODULE_ICONS[meta.module];

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const conditions = [...view.filter, ...filter];
  const list = useQuery({
    queryKey: ['records', meta.module, { conditions, sort, page, pageSize }],
    queryFn: ({ signal }) => api<ListPage>(`/${meta.path}`, {
      query: {
        sort, limit: pageSize, offset: (page - 1) * pageSize, count: true,
        filter: conditions.length ? JSON.stringify(conditions) : undefined,
      },
      signal,
    }),
    placeholderData: keepPreviousData,
    enabled: mode === 'list',
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const fieldByName = new Map(meta.fields.map((f) => [f.name, f]));
  const customByKey = new Map(meta.customFields.map((c) => [`customFields.${c.apiName}`, c]));
  const cols = allColumns(meta).filter((c) => columns.chosen.includes(c.key))
    .sort((a, b) => columns.chosen.indexOf(a.key) - columns.chosen.indexOf(b.key));
  const titleKey = cols.find((c) => meta.titleFields.includes(c.key))?.key ?? cols[0]?.key;

  useEffect(() => setSelected(new Set()), [meta.module, page, sort, params.get('filter'), viewId]);

  const cell = (row: RecordRow, key: string) => {
    const f = fieldByName.get(key);
    if (f) {
      const v = renderValue(f, row, (path, id, text) => <Link to={`/${path}/${id}`} className="text-slate-700 hover:text-brand-700 hover:underline">{text}</Link>);
      if (STATUS_FIELDS.has(key) && v) return <Badge tone={statusTone(v)}>{v}</Badge>;
      return v;
    }
    const c = customByKey.get(key);
    return c ? formatCustom(c, row) : '';
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200/80 bg-white px-6 pt-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          {Icon && <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-brand-50 to-brand-100 text-brand-600 ring-1 ring-brand-200/60"><Icon className="size-[18px]" aria-hidden /></span>}
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">{meta.plural}</h1>
            <p className="text-xs text-slate-500">{list.data?.total !== undefined ? `${total} record${total === 1 ? '' : 's'} in this view` : ' '}</p>
          </div>
          {meta.can.create && (
            <Button className="ml-auto" onClick={() => navigate(`/${meta.path}/new`)}><Plus className="size-4" /> New {meta.label.toLowerCase()}</Button>
          )}
        </div>
        <nav aria-label="Views" className="-mb-px flex gap-1 overflow-x-auto">
          {viewList.map((v) => (
            <button key={v.id} type="button" onClick={() => update({ view: v.id === 'all' ? null : v.id, page: null })}
              className={cn('-mb-px cursor-pointer border-b-2 px-3 py-2.5 text-sm whitespace-nowrap transition-colors',
                v.id === view.id ? 'border-brand-600 font-medium text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800')}>
              {v.label}
            </button>
          ))}
        </nav>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 pt-4">
        <Button variant={showFilters ? 'secondary' : 'outline'} size="sm" onClick={() => setShowFilters((s) => !s)} aria-pressed={showFilters}>
          <Filter className="size-4" /> Filter{filter.length ? ` (${filter.length})` : ''}
        </Button>
        {meta.features.kanban && (
          <Segmented label="View mode" value={mode} onChange={(v) => update({ mode: v === 'list' ? null : v })}
            items={[{ id: 'list', label: <><List className="size-3.5" /> List</>, title: 'List view' }, { id: 'kanban', label: <><KanbanSquare className="size-3.5" /> Board</>, title: 'Kanban view' }]} />
        )}
        {selected.size > 0 && (
          <>
            <span className="text-sm text-slate-600">{selected.size} selected</span>
            <BulkDeleteButton meta={meta} ids={[...selected]}
              titleOf={(id) => { const r = rows.find((x) => x.id === id); return r ? recordTitle(meta, r) : id; }}
              onDone={(gone) => setSelected((s) => { const n = new Set(s); for (const id of gone) n.delete(id); return n; })} />
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          {mode === 'list' && <ColumnChooser meta={meta} chosen={columns.chosen} onChange={columns.save} onReset={columns.reset} />}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 gap-4 px-6 pt-3 pb-6">
        {showFilters && (
          <FilterPanel meta={meta} value={filter} userId={user?.id}
            onApply={(c) => update({ filter: c.length ? JSON.stringify(c) : null, page: null })} />
        )}
        {mode === 'kanban' ? (
          <KanbanBoard meta={meta} conditions={conditions} />
        ) : (
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card">
            <ErrorAlert error={list.error} className="m-3" />
            <div className="min-h-0 flex-1 overflow-auto">
              {list.isPending ? <div className="p-8 text-center"><Spinner /></div> : !rows.length ? (
                <EmptyState icon={Icon ? <Icon className="size-6" /> : undefined} action={!conditions.length && meta.can.create ? <Button size="sm" onClick={() => navigate(`/${meta.path}/new`)}><Plus className="size-4" /> New {meta.label.toLowerCase()}</Button> : undefined} title={conditions.length ? `No ${meta.plural.toLowerCase()} match` : `No ${meta.plural.toLowerCase()} yet`}>
                  {conditions.length ? 'Change or clear the filters.' : meta.can.create ? `Create your first ${meta.label.toLowerCase()}.` : null}
                </EmptyState>
              ) : (
                <table className={cn('w-full text-sm', list.isFetching && 'opacity-70')}>
                  <thead className="sticky top-0 z-10 border-b border-slate-200/80 bg-slate-50/95 text-xs text-slate-500 backdrop-blur">
                    <tr>
                      <th scope="col" className="w-10 px-3 py-2.5">
                        <input type="checkbox" aria-label="Select all" className="size-4 accent-brand-600"
                          checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                          onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                      </th>
                      {cols.map((c) => {
                        const active = sort.replace(/^-/, '') === c.key;
                        const desc = sort.startsWith('-');
                        return (
                          <th key={c.key} scope="col" aria-sort={active ? (desc ? 'descending' : 'ascending') : undefined} className="px-3 py-2.5 text-left font-medium whitespace-nowrap">
                            {c.sortable ? (
                              <button type="button" className="inline-flex cursor-pointer items-center gap-1 hover:text-slate-900"
                                onClick={() => update({ sort: active && !desc ? `-${c.key}` : c.key, page: null })}>
                                {c.label}
                                {active && (desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                              </button>
                            ) : c.label}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((r) => (
                      <tr key={r.id} className={cn('group transition-colors hover:bg-slate-50/80', selected.has(r.id) && 'bg-brand-50/60 hover:bg-brand-50/80')}>
                        <td className="px-3 py-2">
                          <input type="checkbox" aria-label="Select row" className="size-4 accent-brand-600" checked={selected.has(r.id)}
                            onChange={(e) => setSelected((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
                        </td>
                        {cols.map((c) => (
                          <td key={c.key} className="max-w-xs truncate px-3 py-2.5 text-slate-700">
                            {c.key === titleKey ? (
                              <Link to={`/${meta.path}/${r.id}`} className="font-medium text-slate-900 hover:text-brand-700">
                                {String(cell(r, c.key) || recordTitle(meta, r))}
                              </Link>
                            ) : cell(r, c.key)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-slate-200/80 bg-slate-50/50 px-4 py-2 text-sm text-slate-600">
              <span>Total records <strong className="text-slate-900">{total}</strong></span>
              <div className="ml-auto flex items-center gap-3">
                <Select aria-label="Records per page" className="h-8 w-auto text-xs" value={pageSize} onChange={(e) => update({ size: e.target.value === '50' ? null : e.target.value, page: null })}>
                  {[25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
                </Select>
                <span>{total ? `${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, total)}` : '0'}</span>
                <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => update({ page: page - 1 === 1 ? null : String(page - 1) })} aria-label="Previous page">‹</Button>
                <Button variant="ghost" size="sm" disabled={page * pageSize >= total} onClick={() => update({ page: String(page + 1) })} aria-label="Next page">›</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
