import { useQuery } from '@tanstack/react-query';
import { ListPlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Button, Input, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { addSerials, duplicates, parseSerials, serialRange } from '@/lib/serials';
import { cn } from '@/lib/utils';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Serial numbers for a stock movement, entered in bulk: paste a column from Excel, a comma or space separated list, or
 * scan one after another; each becomes a chip. Repeats, numbers already on record (receipts) and numbers not in stock
 * (deliveries) show at once, before saving.
 *
 * mode "new": serials coming into stock (goods receipt, stock added). "pick": serials leaving it (delivery, stock removed),
 * chosen from what is in stock in the warehouse, by paste or by clicking.
 */
export function SerialEntry({ mode, productId, warehouseId, count, value, onChange, onUseCount, label = 'Serial numbers' }: {
  mode: 'new' | 'pick'; productId: string; warehouseId?: string; count: number; value: string[];
  onChange: (v: string[]) => void; onUseCount?: (n: number) => void; label?: string;
}) {
  const [draft, setDraft] = useState('');
  const [range, setRange] = useState<null | { from: string; to: string; error?: string }>(null);
  const [filter, setFilter] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const available = useQuery({
    queryKey: ['inventory', 'serials', productId, warehouseId ?? ''],
    queryFn: ({ signal }) => api<{ id: string; serialNumber: string }[]>('/inventory/serials/available', { query: { productId, warehouseId: warehouseId || undefined }, signal }),
    enabled: mode === 'pick',
  });
  const asked = useDebounced(value, 300);
  const check = useQuery({
    queryKey: ['inventory', 'serials-check', productId, asked],
    queryFn: ({ signal }) => api<{ taken: { serialNumber: string; status: string }[] }>('/inventory/serials/check', { method: 'POST', body: { productId, serials: asked }, signal }),
    enabled: mode === 'new' && asked.length > 0,
    staleTime: 10_000,
  });

  const inStock = useMemo(() => new Set((available.data ?? []).map((s) => s.serialNumber)), [available.data]);
  const dup = duplicates(value);
  const taken = new Set(mode === 'new' ? (check.data?.taken ?? []).map((t) => t.serialNumber).filter((s) => value.includes(s)) : []);
  const missing = mode === 'pick' && available.data ? value.filter((s) => !inStock.has(s)) : [];
  const bad = (s: string) => dup.has(s) || taken.has(s) || missing.includes(s);
  const n = value.length;

  const commit = (text: string) => {
    if (!parseSerials(text).length) return;
    onChange(addSerials(value, text));
    setDraft('');
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (parseSerials(text).length > 1 || /[\s,;]/.test(text.trim())) {
      e.preventDefault();
      commit(`${draft} ${text}`);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ' || e.key === 'Tab') {
      if (!draft.trim()) return;
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  const addRange = () => {
    if (!range) return;
    const run = serialRange(range.from, range.to);
    if (!run) { setRange({ ...range, error: 'Use a first and last number that end in digits with the same prefix, e.g. SN0001 and SN0050' }); return; }
    onChange(addSerials(value, run.join(' ')));
    setRange(null);
  };
  const pickable = (available.data ?? []).filter((s) => !value.includes(s.serialNumber) && s.serialNumber.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-slate-700">{label}</p>
        <span className={cn('text-xs tabular', n === count && !value.some(bad) ? 'font-medium text-emerald-700' : n > count ? 'font-medium text-amber-700' : 'text-slate-500')}>
          {n} of {count}{check.isFetching && <Spinner className="ml-1 inline size-3" />}
        </span>
      </div>

      <div className="flex min-h-16 cursor-text flex-wrap content-start gap-1.5 rounded-lg border border-slate-300 bg-white p-2 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20"
        onClick={() => inputRef.current?.focus()}>
        {value.map((s, i) => (
          <span key={`${s}-${i}`} title={dup.has(s) ? 'Repeated' : taken.has(s) ? 'Already on record' : missing.includes(s) ? 'Not in stock here' : undefined}
            className={cn('inline-flex items-center gap-1 rounded-md border py-0.5 pr-1 pl-2 font-mono text-xs',
              bad(s) ? 'border-red-300 bg-red-50 text-red-800' : i >= count ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-800')}>
            {s}
            <button type="button" aria-label={`Remove ${s}`} className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-white hover:text-slate-700"
              onClick={(e) => { e.stopPropagation(); onChange(value.filter((_, j) => j !== i)); }}>
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input ref={inputRef} aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} onPaste={onPaste} onKeyDown={onKeyDown}
          onBlur={() => commit(draft)} placeholder={n ? '' : 'Paste or scan serial numbers: a column from Excel, or separated by commas, spaces or new lines'}
          className="min-w-40 flex-1 border-0 bg-transparent px-1 py-0.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-slate-400" />
      </div>

      {(dup.size > 0 || taken.size > 0 || missing.length > 0 || n > count) && (
        <ul className="space-y-0.5 text-xs">
          {dup.size > 0 && <li className="text-red-700">Repeated: {[...dup].join(', ')}</li>}
          {taken.size > 0 && <li className="text-red-700">Already on record for this product: {[...taken].join(', ')}</li>}
          {missing.length > 0 && <li className="text-red-700">Not in stock{warehouseId ? ' in this warehouse' : ''}: {missing.join(', ')}</li>}
          {n > count && <li className="text-amber-700">{n - count} more than the quantity of {count}.</li>}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {onUseCount && n > 0 && n !== count && (
          <Button type="button" size="sm" variant="outline" onClick={() => onUseCount(n)}>Set quantity to {n}</Button>
        )}
        {dup.size > 0 && <Button type="button" size="sm" variant="outline" onClick={() => onChange([...new Set(value)])}>Remove repeats</Button>}
        {(taken.size > 0 || missing.length > 0) && (
          <Button type="button" size="sm" variant="outline" onClick={() => onChange(value.filter((s) => !taken.has(s) && !missing.includes(s)))}>Remove the ones in red</Button>
        )}
        {mode === 'new' && !range && <Button type="button" size="sm" variant="ghost" onClick={() => setRange({ from: '', to: '' })}><ListPlus className="size-3.5" /> Add a range</Button>}
        {mode === 'pick' && pickable.length > 0 && n < count && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...value, ...pickable.slice(0, count - n).map((s) => s.serialNumber)])}>
            Pick {Math.min(count - n, pickable.length)} from stock
          </Button>
        )}
        {n > 0 && <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => onChange([])}>Clear all</Button>}
      </div>

      {range && (
        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-slate-600">First<Input aria-label="First serial number" className="mt-1 h-8 w-40 font-mono text-xs" placeholder="SN0001" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value, error: undefined })} /></label>
            <label className="text-xs text-slate-600">Last<Input aria-label="Last serial number" className="mt-1 h-8 w-40 font-mono text-xs" placeholder="SN0050" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value, error: undefined })} /></label>
            <Button type="button" size="sm" onClick={addRange}>Add {serialRange(range.from, range.to)?.length ?? ''}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRange(null)}>Cancel</Button>
          </div>
          {range.error && <p className="mt-1.5 text-xs text-red-700">{range.error}</p>}
        </div>
      )}

      {mode === 'pick' && (
        available.isPending ? <Spinner /> : !available.data?.length ? <p className="text-xs text-amber-700">No serial numbers in stock{warehouseId ? ' in this warehouse' : ''}.</p> : pickable.length > 0 && (
          <div className="rounded-lg border border-slate-200 p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-xs text-slate-500">In stock: click to add</span>
              <Input aria-label="Find a serial number" className="h-7 max-w-48 text-xs" placeholder="Find serial…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {pickable.map((s) => (
                <button key={s.id} type="button" onClick={() => onChange([...value, s.serialNumber])}
                  className="cursor-pointer rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-xs text-slate-700 hover:border-brand-400 hover:bg-brand-50">
                  {s.serialNumber}
                </button>
              ))}
            </div>
          </div>
        )
      )}
    </div>
  );
}

/** Whether a list of serials is ready to save: exactly the quantity, no repeats. */
export const serialsReady = (list: string[], count: number) => list.length === count && duplicates(list).size === 0;
