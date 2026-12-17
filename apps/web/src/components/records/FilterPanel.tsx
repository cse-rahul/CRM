import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Input, Select } from '@/components/ui';
import { LookupInput } from '@/components/records/LookupInput';
import { STATE_OPTIONS } from '@/lib/format';
import type { CustomField, FieldMeta, FilterCondition, ModuleMeta } from '@/lib/types';

type Kind = 'text' | 'number' | 'date' | 'picklist' | 'multi' | 'boolean' | 'lookup' | 'state';

interface FilterSpec {
  key: string;
  label: string;
  kind: Kind;
  options?: string[];
  lookup?: FieldMeta['lookup'];
  custom: boolean;
}

interface Draft { op: string; value: string; values: string[]; lookupText?: string }

const OPS: Record<Kind, { value: string; label: string }[]> = {
  text: [
    { value: 'contains', label: 'contains' }, { value: 'eq', label: 'is' }, { value: 'startsWith', label: 'starts with' },
    { value: 'isEmpty', label: 'is empty' }, { value: 'isNotEmpty', label: 'is not empty' },
  ],
  number: [
    { value: 'eq', label: '=' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' },
    { value: 'isEmpty', label: 'is empty' },
  ],
  date: [
    { value: 'last', label: 'in the last (days)' }, { value: 'gte', label: 'on or after' }, { value: 'lte', label: 'on or before' },
    { value: 'isEmpty', label: 'is empty' },
  ],
  picklist: [{ value: 'in', label: 'is any of' }, { value: 'isEmpty', label: 'is empty' }],
  multi: [{ value: 'includes', label: 'includes' }],
  boolean: [{ value: 'eq', label: 'is' }],
  lookup: [{ value: 'eq', label: 'is' }, { value: 'isEmpty', label: 'is empty' }, { value: 'isNotEmpty', label: 'is not empty' }],
  state: [{ value: 'eq', label: 'is' }, { value: 'isEmpty', label: 'is empty' }],
};

/** Custom fields cannot use these (JSONB paths), see the API's filter.ts. */
const CUSTOM_EXCLUDED = new Set(['isEmpty', 'isNotEmpty', 'ne']);

function standardKind(f: FieldMeta): Kind {
  switch (f.type) {
    case 'integer': case 'currency': case 'percent': case 'quantity': return 'number';
    case 'date': case 'datetime': return 'date';
    case 'picklist': return 'picklist';
    case 'boolean': return 'boolean';
    case 'lookup': return 'lookup';
    case 'state': return 'state';
    default: return 'text';
  }
}

function customKind(c: CustomField): Kind | null {
  switch (c.type) {
    case 'NUMBER': case 'DECIMAL': case 'CURRENCY': return 'number';
    case 'DATE': case 'DATETIME': return 'date';
    case 'PICKLIST': return 'picklist';
    case 'MULTI_PICKLIST': return 'multi';
    case 'BOOLEAN': return 'boolean';
    case 'FORMULA': case 'LOOKUP': return null;
    default: return 'text';
  }
}

export function filterSpecs(meta: ModuleMeta): FilterSpec[] {
  const std: FilterSpec[] = meta.fields.filter((f) => f.filterable).map((f) => ({
    key: f.name, label: f.label, kind: standardKind(f), options: f.options, lookup: f.lookup, custom: false,
  }))
    // Only lookups the UI can search (records and users).
    .filter((s) => s.kind !== 'lookup' || s.lookup?.module === 'USER' || !!s.lookup?.path);
  const custom: FilterSpec[] = meta.customFields.flatMap((c) => {
    const kind = customKind(c);
    return kind ? [{ key: `customFields.${c.apiName}`, label: c.label, kind, options: c.options?.values, custom: true }] : [];
  });
  return [...std, ...custom];
}

const daysAgoIso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

function toCondition(spec: FilterSpec, d: Draft): FilterCondition | null {
  if (d.op === 'isEmpty' || d.op === 'isNotEmpty') return { field: spec.key, op: d.op };
  switch (spec.kind) {
    case 'picklist':
      return d.values.length ? { field: spec.key, op: 'in', value: d.values } : null;
    case 'multi':
      return d.value ? { field: spec.key, op: 'includes', value: d.value } : null;
    case 'boolean':
      return { field: spec.key, op: 'eq', value: d.value !== 'false' };
    case 'date':
      if (d.op === 'last') {
        const n = Number(d.value);
        return Number.isFinite(n) && n > 0 ? { field: spec.key, op: 'gte', value: spec.custom ? daysAgoIso(n).slice(0, 10) : daysAgoIso(n) } : null;
      }
      return d.value ? { field: spec.key, op: d.op as FilterCondition['op'], value: d.value } : null;
    default:
      return d.value.trim() ? { field: spec.key, op: d.op as FilterCondition['op'], value: d.value.trim() } : null;
  }
}

function fromCondition(spec: FilterSpec, c: FilterCondition): Draft {
  const blank: Draft = { op: c.op, value: '', values: [] };
  if (c.op === 'isEmpty' || c.op === 'isNotEmpty') return blank;
  if (spec.kind === 'picklist') return { ...blank, op: 'in', values: Array.isArray(c.value) ? (c.value as string[]) : [] };
  if (spec.kind === 'boolean') return { ...blank, value: String(c.value) };
  if (spec.kind === 'date') return { ...blank, value: String(c.value ?? '').slice(0, 10) };
  return { ...blank, value: String(c.value ?? '') };
}

const defaultDraft = (spec: FilterSpec, userId: string | undefined): Draft => {
  const op = OPS[spec.kind].find((o) => !spec.custom || !CUSTOM_EXCLUDED.has(o.value))!.value;
  if (spec.kind === 'lookup' && spec.lookup?.module === 'USER' && userId) return { op, value: userId, values: [], lookupText: 'Me' };
  if (spec.kind === 'boolean') return { op, value: 'true', values: [] };
  if (spec.kind === 'date') return { op, value: '7', values: [] };
  return { op, value: '', values: [] };
};

/**
 * "Filter by" panel: tick a field, choose how to match, apply. Conditions are combined with AND and
 * kept in the URL so a filtered list can be shared or bookmarked.
 */
export function FilterPanel({
  meta, value, onApply, userId,
}: {
  meta: ModuleMeta;
  value: FilterCondition[];
  onApply: (conditions: FilterCondition[]) => void;
  userId?: string;
}) {
  const specs = useMemo(() => filterSpecs(meta), [meta]);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState({ standard: true, custom: true });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  useEffect(() => {
    const next: Record<string, Draft> = {};
    for (const c of value) {
      const spec = specs.find((s) => s.key === c.field);
      if (spec) next[c.field] = fromCondition(spec, c);
    }
    setDrafts(next);
  }, [value, specs]);

  const visible = specs.filter((s) => s.label.toLowerCase().includes(search.toLowerCase()));
  const groups = [
    { id: 'standard' as const, label: 'Filter by fields', items: visible.filter((s) => !s.custom) },
    { id: 'custom' as const, label: 'Custom fields', items: visible.filter((s) => s.custom) },
  ];

  const apply = () => {
    const conds = Object.entries(drafts)
      .map(([key, d]) => { const spec = specs.find((s) => s.key === key); return spec ? toCondition(spec, d) : null; })
      .filter((c): c is FilterCondition => !!c);
    onApply(conds);
  };

  const set = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ({ ...ds, [key]: { ...ds[key]!, ...patch } }));

  return (
    <aside aria-label="Filters" className="flex w-72 shrink-0 flex-col rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 p-3">
        <p className="mb-2 text-sm font-semibold text-slate-900">Filter {meta.plural} by</p>
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
          <Input aria-label="Search fields" placeholder="Search" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {groups.map((g) => !!g.items.length && (
          <div key={g.id} className="mb-3">
            <button type="button" className="mb-1 flex w-full cursor-pointer items-center gap-1 text-sm font-semibold text-slate-800"
              onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))} aria-expanded={open[g.id]}>
              {open[g.id] ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />} {g.label}
            </button>
            {open[g.id] && (
              <ul className="space-y-1.5">
                {g.items.map((s) => {
                  const d = drafts[s.key];
                  return (
                    <li key={s.key}>
                      <Checkbox
                        label={s.label}
                        checked={!!d}
                        onChange={(e) => setDrafts((ds) => {
                          const { [s.key]: _, ...rest } = ds;
                          return e.target.checked ? { ...rest, [s.key]: defaultDraft(s, userId) } : rest;
                        })}
                      />
                      {d && (
                        <div className="mt-1.5 mb-2 ml-6 space-y-1.5">
                          {OPS[s.kind].length > 1 && (
                            <Select aria-label={`${s.label} condition`} className="h-8 text-xs" value={d.op} onChange={(e) => set(s.key, { op: e.target.value })}>
                              {OPS[s.kind].filter((o) => !s.custom || !CUSTOM_EXCLUDED.has(o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </Select>
                          )}
                          {d.op !== 'isEmpty' && d.op !== 'isNotEmpty' && (
                            <FilterValue spec={s} draft={d} onChange={(patch) => set(s.key, patch)} />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ))}
        {!visible.length && <p className="text-sm text-slate-500">No fields match.</p>}
      </div>
      <div className="flex gap-2 border-t border-slate-200 px-3 py-3">
        <Button size="sm" className="flex-1" onClick={apply}>Apply filter</Button>
        <Button size="sm" variant="outline" onClick={() => { setDrafts({}); onApply([]); }}>Clear</Button>
      </div>
    </aside>
  );
}

function FilterValue({ spec, draft, onChange }: { spec: FilterSpec; draft: Draft; onChange: (p: Partial<Draft>) => void }) {
  const cls = 'h-8 text-xs';
  switch (spec.kind) {
    case 'picklist':
      return (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-slate-200 p-2">
          {(spec.options ?? []).map((o) => (
            <Checkbox key={o} label={o} className="text-xs" checked={draft.values.includes(o)}
              onChange={(e) => onChange({ values: e.target.checked ? [...draft.values, o] : draft.values.filter((v) => v !== o) })} />
          ))}
        </div>
      );
    case 'multi':
      return (
        <Select aria-label={spec.label} className={cls} value={draft.value} onChange={(e) => onChange({ value: e.target.value })}>
          <option value="">Choose…</option>
          {(spec.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      );
    case 'boolean':
      return (
        <Select aria-label={spec.label} className={cls} value={draft.value} onChange={(e) => onChange({ value: e.target.value })}>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </Select>
      );
    case 'state':
      return (
        <Select aria-label={spec.label} className={cls} value={draft.value} onChange={(e) => onChange({ value: e.target.value })}>
          <option value="">Choose…</option>
          {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
        </Select>
      );
    case 'date':
      return draft.op === 'last'
        ? <Input aria-label={`${spec.label} days`} className={cls} inputMode="numeric" value={draft.value} onChange={(e) => onChange({ value: e.target.value.replace(/\D/g, '') })} />
        : <Input aria-label={spec.label} className={cls} type="date" value={draft.value} onChange={(e) => onChange({ value: e.target.value })} />;
    case 'lookup':
      return (
        <LookupInput
          target={spec.lookup!.module}
          path={spec.lookup!.path}
          value={draft.value || null}
          text={draft.lookupText}
          onChange={(id, o) => onChange({ value: id ?? '', lookupText: o?.text })}
        />
      );
    case 'number':
      return <Input aria-label={spec.label} className={cls} inputMode="decimal" value={draft.value} onChange={(e) => onChange({ value: e.target.value })} />;
    default:
      return <Input aria-label={spec.label} className={cls} value={draft.value} onChange={(e) => onChange({ value: e.target.value })} />;
  }
}
