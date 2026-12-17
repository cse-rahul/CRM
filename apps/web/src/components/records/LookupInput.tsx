import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { lookupText } from '@/lib/fields';
import type { ListPage, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface LookupOption { id: string; text: string; sub?: string; row?: Record<string, unknown> }

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search a module's records (or users) by name for a lookup field. */
async function searchOptions(target: string, path: string | null, q: string, signal: AbortSignal): Promise<LookupOption[]> {
  if (target === 'USER') {
    const users = await api<{ id: string; name: string; email: string }[]>('/users/lookup', { query: { q }, signal });
    return users.map((u) => ({ id: u.id, text: u.name, sub: u.email }));
  }
  if (!path) return [];
  const page = await api<ListPage<RecordRow>>(`/${path}`, { query: { q, limit: 10 }, signal });
  return page.items.map((r) => ({
    id: r.id,
    text: lookupText(r) || r.id,
    sub: [r.company, r.email, r.gstin, (r.account as { name?: string } | null)?.name].find((v) => typeof v === 'string' && v) as string | undefined,
    row: r,
  }));
}

/**
 * Combobox for a lookup: shows the chosen record as a chip; typing searches the target module.
 * The server checks again that the record exists and is visible to the user.
 */
export function LookupInput({
  target, path, value, text, onChange, id, disabled, placeholder, invalid, describedBy,
}: {
  target: string;
  path: string | null;
  value: string | null | undefined;
  text?: string;
  onChange: (id: string | null, option?: LookupOption) => void;
  id?: string;
  disabled?: boolean;
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [label, setLabel] = useState(text ?? '');
  const debounced = useDebounced(q.trim(), 200);
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => setLabel(text ?? ''), [text]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const options = useQuery({
    queryKey: ['lookup', target, debounced],
    queryFn: ({ signal }) => searchOptions(target, path, debounced, signal),
    enabled: open,
    staleTime: 15_000,
  });
  const items = options.data ?? [];

  const choose = (o: LookupOption) => {
    setLabel(o.text);
    setQ('');
    setOpen(false);
    onChange(o.id, o);
  };

  if (value && !open) {
    return (
      <div className={cn('flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm shadow-sm', disabled && 'bg-slate-50 text-slate-500')}>
        <span id={id} className="flex-1 truncate" aria-describedby={describedBy}>{label || 'Selected'}</span>
        {!disabled && (
          <>
            <button type="button" className="cursor-pointer text-xs text-brand-700 hover:underline" onClick={() => setOpen(true)}>Change</button>
            <button type="button" aria-label="Clear" className="cursor-pointer text-slate-400 hover:text-slate-700" onClick={() => { setLabel(''); onChange(null); }}>
              <X className="size-4" />
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div ref={boxRef} className="relative">
      <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-activedescendant={open && items[active] ? `${listId}-${active}` : undefined}
        disabled={disabled}
        autoFocus={open && !!value}
        value={q}
        placeholder={placeholder ?? 'Search…'}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && open && items[active]) { e.preventDefault(); choose(items[active]!); }
          if (e.key === 'Escape') setOpen(false);
        }}
        className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm shadow-sm placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 focus:outline-none aria-[invalid=true]:border-red-500"
      />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg">
          {options.isFetching && !items.length ? (
            <li className="px-3 py-2 text-sm text-slate-500">Searching…</li>
          ) : !items.length ? (
            <li className="px-3 py-2 text-sm text-slate-500">No matches</li>
          ) : items.map((o, i) => (
            <li
              key={o.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}
              className={cn('cursor-pointer px-3 py-1.5', i === active && 'bg-brand-50')}
            >
              <p className="truncate text-sm text-slate-900">{o.text}</p>
              {o.sub && <p className="truncate text-xs text-slate-500">{o.sub}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
