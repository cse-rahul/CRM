import { useQuery } from '@tanstack/react-query';
import { Link2, ListPlus, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Badge, Button, Input, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCalendarDate } from '@/lib/format';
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
 * chosen from what is in stock in the warehouse: pasted or scanned, auto-picked oldest first (FIFO) or from the goods
 * receipts of a purchase order raised for this sales order, or picked by receipt.
 */
export function SerialEntry({ mode, productId, warehouseId, salesOrderId, exclude = [], count, value, onChange, onUseCount, label = 'Serial numbers' }: {
  mode: 'new' | 'pick'; productId: string; warehouseId?: string; count: number; value: string[];
  /** Deliveries: the sales order, so serials bought for it (back-to-back purchase) come first. */
  salesOrderId?: string;
  /** Serials already chosen on other lines of the same movement. */
  exclude?: string[];
  onChange: (v: string[]) => void; onUseCount?: (n: number) => void; label?: string;
}) {
  const [draft, setDraft] = useState('');
  const [range, setRange] = useState<null | { from: string; to: string; error?: string }>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const available = useQuery({
    queryKey: ['inventory', 'serials', productId, warehouseId ?? '', salesOrderId ?? ''],
    queryFn: ({ signal }) => api<AvailableSerial[]>('/inventory/serials/available', {
      query: { productId, warehouseId: warehouseId || undefined, salesOrderId: salesOrderId || undefined }, signal,
    }),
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
  const elsewhere = value.filter((s) => exclude.includes(s));
  const bad = (s: string) => dup.has(s) || taken.has(s) || missing.includes(s) || exclude.includes(s);
  const origin = useMemo(() => new Map((available.data ?? []).map((a) => [a.serialNumber, a])), [available.data]);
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
          <span key={`${s}-${i}`} title={dup.has(s) ? 'Repeated' : taken.has(s) ? 'Already on record' : missing.includes(s) ? 'Not in stock here' : exclude.includes(s) ? 'Picked on another line' : originText(origin.get(s))}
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

      {(dup.size > 0 || taken.size > 0 || missing.length > 0 || elsewhere.length > 0 || n > count) && (
        <ul className="space-y-0.5 text-xs">
          {dup.size > 0 && <li className="text-red-700">Repeated: {[...dup].join(', ')}</li>}
          {taken.size > 0 && <li className="text-red-700">Already on record for this product: {[...taken].join(', ')}</li>}
          {missing.length > 0 && <li className="text-red-700">Not in stock{warehouseId ? ' in this warehouse' : ''}: {missing.join(', ')}</li>}
          {elsewhere.length > 0 && <li className="text-red-700">Already picked on another line: {elsewhere.join(', ')}</li>}
          {n > count && <li className="text-amber-700">{n - count} more than the quantity of {count}.</li>}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {onUseCount && n > 0 && n !== count && (
          <Button type="button" size="sm" variant="outline" onClick={() => onUseCount(n)}>Set quantity to {n}</Button>
        )}
        {dup.size > 0 && <Button type="button" size="sm" variant="outline" onClick={() => onChange([...new Set(value)])}>Remove repeats</Button>}
        {(taken.size > 0 || missing.length > 0 || elsewhere.length > 0) && (
          <Button type="button" size="sm" variant="outline" onClick={() => onChange(value.filter((s) => !taken.has(s) && !missing.includes(s) && !exclude.includes(s)))}>Remove the ones in red</Button>
        )}
        {mode === 'new' && !range && <Button type="button" size="sm" variant="ghost" onClick={() => setRange({ from: '', to: '' })}><ListPlus className="size-3.5" /> Add a range</Button>}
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
        available.isPending ? <Spinner /> : !available.data?.length
          ? <p className="text-xs text-amber-700">No serial numbers in stock{warehouseId ? ' in this warehouse' : ''}.</p>
          : <StockPicker stock={available.data} value={value} exclude={exclude} count={count} onChange={onChange} />
      )}
    </div>
  );
}

/** Whether a list of serials is ready to save: exactly the quantity, no repeats. */
export const serialsReady = (list: string[], count: number) => list.length === count && duplicates(list).size === 0;

export interface AvailableSerial {
  id: string; serialNumber: string; warehouseId: string | null; warehouse: string | null; receivedDate: string | null;
  goodsReceipt: { id: string; number: string } | null; purchaseOrder: { id: string; number: string } | null; vendor: string | null;
  /** Bought on a purchase order raised for this sales order. */
  forOrder: boolean;
}

const originText = (a: AvailableSerial | undefined) => (a
  ? [a.goodsReceipt ? `GRN ${a.goodsReceipt.number}` : 'Opening stock or adjustment', a.receivedDate && `received ${formatCalendarDate(a.receivedDate)}`, a.vendor].filter(Boolean).join(' · ')
  : undefined);

/**
 * Serials in stock, oldest first, grouped by the goods receipt they came in on. One click fills the rest of the quantity
 * oldest first (FIFO), or from receipts bought for this order; a receipt's serials can be added together, or one by one.
 */
function StockPicker({ stock, value, exclude, count, onChange }: {
  stock: AvailableSerial[]; value: string[]; exclude: string[]; count: number; onChange: (v: string[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const chosen = new Set(value);
  const free = stock.filter((s) => !chosen.has(s.serialNumber) && !exclude.includes(s.serialNumber));
  const left = Math.max(0, count - value.length);
  const forOrder = free.filter((s) => s.forOrder);
  const take = (list: AvailableSerial[], k = left) => onChange([...value, ...list.slice(0, k).map((s) => s.serialNumber)]);
  const f = filter.trim().toLowerCase();
  const shown = stock.filter((s) => !exclude.includes(s.serialNumber) && (!f || s.serialNumber.toLowerCase().includes(f)
    || (s.goodsReceipt?.number.toLowerCase().includes(f) ?? false) || (s.purchaseOrder?.number.toLowerCase().includes(f) ?? false)));
  const groups: { key: string; head: AvailableSerial; items: AvailableSerial[] }[] = [];
  for (const s of shown) {
    const key = s.goodsReceipt?.id ?? `none:${s.warehouseId ?? ''}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(s); else groups.push({ key, head: s, items: [s] });
  }
  const toggle = (serial: string) => onChange(chosen.has(serial) ? value.filter((v) => v !== serial) : [...value, serial]);

  return (
    <div className="rounded-lg border border-slate-200">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-2.5 py-2">
        <span className="text-xs font-medium text-slate-600">Auto-pick</span>
        <Button type="button" size="sm" variant="outline" disabled={!left || !free.length} onClick={() => take(free)} title="The serials received first leave first">
          <Sparkles className="size-3.5" /> Oldest first (FIFO){left && free.length ? ` · ${Math.min(left, free.length)}` : ''}
        </Button>
        {forOrder.length > 0 && (
          <Button type="button" size="sm" variant="outline" disabled={!left} onClick={() => take(forOrder)} title="Serials received on a purchase order raised for this sales order">
            <Link2 className="size-3.5" /> Bought for this order · {Math.min(left || forOrder.length, forOrder.length)}
          </Button>
        )}
        <Input aria-label="Find a serial number or GRN" className="ml-auto h-7 max-w-52 text-xs" placeholder="Find serial, GRN or PO…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
        {!groups.length && <p className="px-3 py-3 text-xs text-slate-500">Nothing matches.</p>}
        {groups.map((g) => {
          const open = g.items.filter((s) => !chosen.has(s.serialNumber));
          return (
            <section key={g.key} className="px-2.5 py-2" aria-label={g.head.goodsReceipt ? `GRN ${g.head.goodsReceipt.number}` : 'Opening stock or adjustments'}>
              <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="font-medium text-slate-800">{g.head.goodsReceipt ? `GRN ${g.head.goodsReceipt.number}` : 'Opening stock or adjustments'}</span>
                {g.head.receivedDate && <span className="text-slate-500">{formatCalendarDate(g.head.receivedDate)}</span>}
                {g.head.vendor && <span className="text-slate-500">· {g.head.vendor}</span>}
                {g.head.purchaseOrder && <span className="text-slate-500">· PO {g.head.purchaseOrder.number}</span>}
                {g.head.warehouse && <span className="text-slate-500">· {g.head.warehouse}</span>}
                {g.head.forOrder && <Badge tone="brand">For this order</Badge>}
                <span className="ml-auto text-slate-500">{open.length} of {g.items.length} free</span>
                {open.length > 0 && left > 0 && (
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => take(open)}>
                    Add {Math.min(left, open.length) === open.length ? 'all' : Math.min(left, open.length)}
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {g.items.map((s) => {
                  const on = chosen.has(s.serialNumber);
                  return (
                    <button key={s.id} type="button" aria-pressed={on} onClick={() => toggle(s.serialNumber)}
                      className={cn('cursor-pointer rounded-md border px-2 py-0.5 font-mono text-xs transition-colors',
                        on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-400 hover:bg-brand-50/50')}>
                      {s.serialNumber}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
