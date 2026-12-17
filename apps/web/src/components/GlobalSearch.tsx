import { useQuery } from '@tanstack/react-query';
import { FileText, Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Dialog, Spinner } from '@/components/ui';
import { MODULE_ICONS } from '@/components/AppShell';
import { api } from '@/lib/api';
import { useModules } from '@/lib/meta';
import type { SearchHit } from '@/lib/types';
import { cn } from '@/lib/utils';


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
    if (!open) setQ('');
  }, [open]);

  const results = useQuery({
    queryKey: ['search', debounced],
    queryFn: ({ signal }) => api<{ items: SearchHit[] }>('/search', { query: { q: debounced }, signal }),
    enabled: open && debounced.length >= 2,
    staleTime: 10_000,
  });
  const hits = results.data?.items ?? [];

  useEffect(() => setActive(0), [debounced]);

  const go = (hit: SearchHit) => {
    const m = byModule.get(hit.module);
    if (!m) return;
    onOpenChange(false);
    navigate(`/${m.path}/${hit.recordId}`);
  };

  return (
    <Dialog open={open} onClose={() => onOpenChange(false)} className="mt-[12vh] mb-auto max-w-xl" labelledBy={`${listId}-label`}>
      <div className="flex items-center gap-2 border-b border-slate-200 px-4">
        <Search className="size-4 text-slate-400" aria-hidden />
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
          placeholder="Search leads, contacts, accounts, deals, quotes, invoices…"
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listId}
          aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
          className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
        />
        <kbd className="rounded border border-slate-200 px-1.5 text-[10px] text-slate-500">Esc</kbd>
      </div>
      <div className="max-h-[50vh] overflow-y-auto p-2">
        {debounced.length < 2 ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">Type at least 2 characters.</p>
        ) : results.isFetching && !hits.length ? (
          <div className="px-3 py-6 text-center"><Spinner label="Searching" /></div>
        ) : !hits.length ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">No results for “{debounced}”.</p>
        ) : (
          <ul id={listId} role="listbox">
            {hits.map((h, i) => {
              const m = byModule.get(h.module);
              const Icon = MODULE_ICONS[h.module] ?? FileText;
              return (
                <li
                  key={`${h.module}:${h.recordId}`}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(h)}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === active && 'bg-brand-50')}
                >
                  <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{h.title}</p>
                    {h.subtitle && <p className="truncate text-xs text-slate-500">{h.subtitle}</p>}
                  </div>
                  <Badge>{m?.label ?? h.module}</Badge>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
