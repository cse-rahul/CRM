import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Building2, Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, EmptyState, ErrorAlert, Input, PageHeader, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, stateName } from '@/lib/format';
import type { Account, Page } from '@/lib/types';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 50;

function SortHeader({ field, label, sort, onSort }: { field: string; label: string; sort: string; onSort: (s: string) => void }) {
  const active = sort.replace(/^-/, '') === field;
  const desc = sort.startsWith('-');
  return (
    <th scope="col" aria-sort={active ? (desc ? 'descending' : 'ascending') : 'none'} className="px-4 py-2.5 text-left font-medium">
      <button type="button" className="inline-flex cursor-pointer items-center gap-1 hover:text-slate-900" onClick={() => onSort(active && !desc ? `-${field}` : field)}>
        {label}
        {active && (desc ? <ArrowDown className="size-3" aria-hidden /> : <ArrowUp className="size-3" aria-hidden />)}
      </button>
    </th>
  );
}

export function AccountsListPage() {
  const { can, fieldAccess } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const sort = params.get('sort') ?? '-createdAt';
  const [draft, setDraft] = useState(q);

  // Debounce typing into the URL so the list query and browser history stay in step.
  useEffect(() => {
    const t = setTimeout(() => {
      if (draft.trim() === q) return;
      const next = new URLSearchParams(params);
      if (draft.trim()) next.set('q', draft.trim());
      else next.delete('q');
      setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [draft, q, params, setParams]);

  const list = useInfiniteQuery({
    queryKey: ['accounts', { q, sort }],
    queryFn: ({ pageParam, signal }) =>
      api<Page<Account>>('/accounts', { query: { q, sort, limit: PAGE_SIZE, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const showGstin = fieldAccess('ACCOUNT', 'gstin') !== 'HIDDEN';

  const setSort = (s: string) => {
    const next = new URLSearchParams(params);
    next.set('sort', s);
    setParams(next, { replace: true });
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Accounts"
        description="Companies you sell to."
        actions={can('ACCOUNT', 'create') && (
          <Button onClick={() => navigate('/accounts/new')}><Plus className="size-4" aria-hidden /> New account</Button>
        )}
      />

      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
        <Input aria-label="Filter accounts" placeholder="Filter by name" className="pl-9" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </div>

      <ErrorAlert error={list.error} className="mb-4" />

      <Card className="overflow-hidden">
        {list.isPending ? (
          <div className="p-8 text-center"><Spinner /></div>
        ) : !rows.length ? (
          <EmptyState icon={<Building2 className="size-8" />} title={q ? 'No matching accounts' : 'No accounts yet'}>
            {q ? 'Try a different name, or press Ctrl+K to search by GSTIN or phone.' : can('ACCOUNT', 'create') ? 'Create your first account to get started.' : null}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                <tr>
                  <SortHeader field="name" label="Name" sort={sort} onSort={setSort} />
                  {showGstin && <th scope="col" className="px-4 py-2.5 text-left font-medium">GSTIN</th>}
                  <th scope="col" className="px-4 py-2.5 text-left font-medium">State</th>
                  <th scope="col" className="px-4 py-2.5 text-left font-medium">Owner</th>
                  <SortHeader field="createdAt" label="Created" sort={sort} onSort={setSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <Link to={`/accounts/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.name}</Link>
                      {a.industry && <p className="text-xs text-slate-500">{a.industry}</p>}
                    </td>
                    {showGstin && <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{a.gstin ?? '—'}</td>}
                    <td className="px-4 py-2.5 text-slate-700">{stateName(a.billingStateCode)}</td>
                    <td className="px-4 py-2.5 text-slate-700">{a.owner?.name ?? '—'}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">{formatDate(a.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {list.hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="outline" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button>
        </div>
      )}
      <p className={cn('mt-3 text-xs text-slate-500', !rows.length && 'hidden')}>
        Showing {rows.length}{list.hasNextPage ? '+' : ''} account{rows.length === 1 ? '' : 's'}
      </p>
    </div>
  );
}
