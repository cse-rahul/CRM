import { useQuery } from '@tanstack/react-query';
import { FileText, Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog, Spinner } from '@/components/ui';
import { MODULE_ICONS } from '@/components/AppShell';
import { api } from '@/lib/api';
import { useModules } from '@/lib/meta';
import type { SearchHit } from '@/lib/types';
import { cn } from '@/lib/utils';


/** Modules the search index covers (the API's SEARCHABLE). */
const SEARCHABLE = ['LEAD', 'CONTACT', 'ACCOUNT', 'DEAL', 'PRODUCT', 'QUOTE', 'SALES_ORDER', 'INVOICE', 'VENDOR', 'PURCHASE_ORDER', 'ASSET', 'TASK', 'MEETING', 'CALL'];
/** Hits shown per module with all modules, and with one module chosen. */
const GROUP_CAP = 5;
const FILTERED_CAP = 25;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Ctrl+K / ⌘K search across every module the user can see. */
export function GlobalSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [scope, setScope] = useState('');
  const debounced = useDebounced(q.trim(), 200);
  const navigate = useNavigate();
  const modules = useModules();
  const byModule = new Map((modules.data ?? []).map((m) => [m.module, m]));
  const listId = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) { setQ(''); setScope(''); }
  }, [open]);

  const results = useQuery({
    queryKey: ['search', debounced, scope],
    queryFn: ({ signal }) => api<{ items: SearchHit[] }>('/search', {
      query: { q: debounced, limit: 50, perModule: scope ? FILTERED_CAP : GROUP_CAP, ...(scope ? { modules: scope } : {}) }, signal,
    }),
    enabled: open && debounced.length >= 2,
    staleTime: 10_000,
    placeholderData: (prev) => prev,
  });

  // Results grouped by module, in sidebar order; keyboard moves through them as one list.
  const groups = groupHits(results.data?.items ?? [], (modules.data ?? []).map((m) => m.module));
  const hits = groups.flatMap((g) => g.hits);
  const cap = scope ? FILTERED_CAP : GROUP_CAP;
  const searchable = (modules.data ?? []).filter((m) => SEARCHABLE.includes(m.module));

  useEffect(() => setActive(0), [debounced, scope]);

  const go = (hit: SearchHit) => {
    const m = byModule.get(hit.module);
    if (!m) return;
    onOpenChange(false);
    navigate(`/${m.path}/${hit.recordId}`);
  };

  let index = -1;
  return (
    <Dialog open={open} onClose={() => onOpenChange(false)} className="mt-[12vh] mb-auto max-w-2xl" labelledBy={`${listId}-label`}>
      <div className="flex items-center gap-2 border-b border-slate-200 pr-4">
        <label htmlFor={`${listId}-scope`} className="sr-only">Search in</label>
        <select id={`${listId}-scope`} value={scope} onChange={(e) => setScope(e.target.value)}
          className="h-12 max-w-40 border-r border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none">
          <option value="">All modules</option>
          {searchable.map((m) => <option key={m.module} value={m.module}>{m.plural}</option>)}
        </select>
        <Search className="ml-2 size-4 text-slate-400" aria-hidden />
        <label id={`${listId}-label`} htmlFor={`${listId}-input`} className="sr-only">Search</label>
        <input
          id={`${listId}-input`}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === 'Enter' && hits[active]) { e.preventDefault(); go(hits[active]!); }
          }}
          placeholder={scope ? `Search ${byModule.get(scope)?.plural.toLowerCase() ?? ''}…` : 'Search leads, contacts, accounts, deals, quotes, invoices…'}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listId}
          aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
          className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
        />
        <kbd className="rounded border border-slate-200 px-1.5 text-[10px] text-slate-500">Esc</kbd>
      </div>
      <div className="max-h-[60vh] overflow-y-auto">
        {debounced.length < 2 ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">Type at least 2 characters.</p>
        ) : results.isFetching && !hits.length ? (
          <div className="px-3 py-6 text-center"><Spinner label="Searching" /></div>
        ) : !hits.length ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">No results for “{debounced}”{scope ? ` in ${byModule.get(scope)?.plural ?? scope}` : ''}.</p>
        ) : (
          <div id={listId} role="listbox" aria-label="Search results">
            {groups.map((g) => {
              const m = byModule.get(g.module);
              const Icon = MODULE_ICONS[g.module] ?? FileText;
              const more = g.hits.length >= cap;
              return (
                <section key={g.module} role="group" aria-labelledby={`${listId}-g-${g.module}`}>
                  <div className="sticky top-0 z-10 flex items-center gap-2.5 border-b border-slate-100 bg-white/95 px-4 py-2 backdrop-blur">
                    <span className="grid size-7 place-items-center rounded-full bg-slate-100"><Icon className="size-3.5 text-slate-600" aria-hidden /></span>
                    <h3 id={`${listId}-g-${g.module}`} className="text-sm font-semibold text-slate-800">{m?.plural ?? g.module}</h3>
                    <span className="text-xs text-slate-500">{g.hits.length}{more ? '+' : ''}</span>
                  </div>
                  <ul className="py-1">
                    {g.hits.map((h) => {
                      index += 1;
                      const i = index;
                      return (
                        <li
                          key={`${h.module}:${h.recordId}`}
                          id={`${listId}-${i}`}
                          role="option"
                          aria-selected={i === active}
                          onMouseEnter={() => setActive(i)}
                          onClick={() => go(h)}
                          className={cn('mx-2 cursor-pointer rounded-md px-3 py-2', i === active && 'bg-brand-50')}
                        >
                          <p className="truncate text-sm text-slate-900">{h.title}</p>
                          {h.subtitle && <p className="truncate text-xs text-slate-500">{h.subtitle}</p>}
                        </li>
                      );
                    })}
                  </ul>
                  {more && !scope && (
                    <button type="button" onClick={() => setScope(g.module)} className="mx-5 mb-2 text-xs font-medium text-brand-700 hover:underline">
                      Show more {(m?.plural ?? g.module).toLowerCase()}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Hits by module, in the given module order (best match first inside each module). */
export function groupHits(hits: SearchHit[], order: string[]): { module: string; hits: SearchHit[] }[] {
  const by = new Map<string, SearchHit[]>();
  for (const h of hits) by.set(h.module, [...(by.get(h.module) ?? []), h]);
  const rank = (m: string) => { const i = order.indexOf(m); return i < 0 ? order.length : i; };
  return [...by.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([module, list]) => ({ module, hits: list.sort((x, y) => y.score - x.score) }));
}
