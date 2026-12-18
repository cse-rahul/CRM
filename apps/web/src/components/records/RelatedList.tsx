import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, ErrorAlert, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { lookupText, recordTitle, renderValue, STATUS_FIELDS, statusTone } from '@/lib/fields';
import { useModuleMeta } from '@/lib/meta';
import type { FieldMeta, ListPage, RecordRow } from '@/lib/types';

/** Lookups a new related record takes over from its parent: a quote from a deal gets the deal's account and contact. */
const CARRIED = new Set(['ACCOUNT', 'CONTACT', 'DEAL', 'QUOTE', 'SALES_ORDER']);

/** Query string for a new related record: the parent itself, plus the parent's account, contact, deal… where the new record has that lookup. */
export function relatedNewParams(fields: FieldMeta[], field: string, parentId: string, parentTitle: string, parent?: RecordRow): URLSearchParams {
  const params = new URLSearchParams({ [field]: parentId, [`${field}__text`]: parentTitle });
  if (!parent) return params;
  for (const f of fields) {
    if (!f.lookup || f.name === field || !CARRIED.has(f.lookup.module)) continue;
    const id = parent[f.name];
    const text = lookupText(parent[f.lookup.relation]);
    if (typeof id === 'string' && id && text) { params.set(f.name, id); params.set(`${f.name}__text`, text); }
  }
  return params;
}

/** Records of another module that point at this one (an account's contacts, deals, quotes…). */
export function RelatedList({
  module, path, field, label, parentId, parentTitle, parent,
}: { module: string; path: string; field: string; label: string; parentId: string; parentTitle: string; parent?: RecordRow }) {
  const meta = useModuleMeta(module);
  const filter = JSON.stringify([{ field, op: 'eq', value: parentId }]);
  const rows = useQuery({
    queryKey: ['records', module, 'related', field, parentId],
    queryFn: ({ signal }) => api<ListPage>(`/${path}`, { query: { filter, limit: 10, count: true, sort: '-createdAt' }, signal }),
  });
  const cols = (meta.data?.fields ?? []).filter((f) => f.list && f.name !== field && f.name !== 'ownerId').slice(0, 4);
  const titleField = meta.data?.titleFields[0];
  const newHref = `/${path}/new?${relatedNewParams(meta.data?.fields ?? [], field, parentId, parentTitle, parent)}`;

  return (
    <Card id={`related-${module}`} className="scroll-mt-4">
      <div className="flex items-center justify-between gap-4 border-b border-slate-100 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">
          {label} <span className="font-normal text-slate-500">{rows.data?.total !== undefined ? `(${rows.data.total})` : ''}</span>
        </h2>
        <div className="flex items-center gap-3 text-sm">
          {!!rows.data?.total && rows.data.total > 10 && (
            <Link to={`/${path}?filter=${encodeURIComponent(filter)}`} className="text-brand-700 hover:underline">View all</Link>
          )}
          {meta.data?.can.create && (
            <Link to={newHref} className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"><Plus className="size-4" /> New</Link>
          )}
        </div>
      </div>
      {rows.isPending || !meta.data ? <Spinner className="m-4" /> : rows.error ? <ErrorAlert error={rows.error} className="m-4" /> : !rows.data.items.length ? (
        <p className="px-5 py-4 text-sm text-slate-500">No {label.toLowerCase()} yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50/70 text-xs text-slate-500">
              <tr>
                <th className="px-5 py-2 text-left font-medium">{meta.data.fields.find((f) => f.name === titleField)?.label ?? 'Name'}</th>
                {cols.filter((c) => c.name !== titleField).map((c) => <th key={c.name} className="px-5 py-2 text-left font-medium">{c.label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.data.items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-5 py-2.5"><Link to={`/${path}/${r.id}`} className="font-medium text-slate-900 hover:text-brand-700">{recordTitle(meta.data!, r)}</Link></td>
                  {cols.filter((c) => c.name !== titleField).map((c) => {
                    const v = renderValue(c, r);
                    return <td key={c.name} className="px-5 py-2.5 text-slate-700">{STATUS_FIELDS.has(c.name) && v ? <Badge tone={statusTone(v)}>{v}</Badge> : v}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
