import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Small single-series charts in plain HTML. One hue (chart-1), thin marks with 4px rounded data ends anchored to
 * the baseline, a 2px gap between bars, recessive axes, a hover tooltip on every mark and direct value labels.
 */

export interface Datum { key: string; label: string; value: number; display: string; detail?: ReactNode }

function Tooltip({ d, className }: { d: Datum; className?: string }) {
  return (
    <div role="tooltip" className={cn('pointer-events-none absolute z-20 min-w-32 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-pop', className)}>
      <p className="font-medium">{d.label}</p>
      <p className="text-slate-300 tabular">{d.display}</p>
      {d.detail && <p className="text-slate-400">{d.detail}</p>}
    </div>
  );
}

/** Horizontal bars, one per category, value labelled at the end of the bar. */
export function BarList({ data, emptyText = 'No data yet', onSelect }: { data: Datum[]; emptyText?: string; onSelect?: (d: Datum) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  if (!data.length || max === 0) return <p className="py-8 text-center text-sm text-slate-400">{emptyText}</p>;
  return (
    <ul className="space-y-[2px]">
      {data.map((d) => {
        const pct = max ? (d.value / max) * 100 : 0;
        return (
          <li key={d.key} className="relative">
            <button
              type="button"
              onMouseEnter={() => setHover(d.key)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(d.key)} onBlur={() => setHover(null)}
              onClick={() => onSelect?.(d)}
              aria-label={`${d.label}: ${d.display}`}
              className={cn('grid w-full grid-cols-[minmax(6rem,9rem)_minmax(0,1fr)] items-center gap-3 rounded-md px-1 py-1.5 text-left', onSelect ? 'cursor-pointer' : 'cursor-default', hover === d.key && 'bg-slate-50')}
            >
              <span className="truncate text-xs text-slate-600">{d.label}</span>
              <span className="flex min-w-0 items-center gap-2">
                <span className="h-3 rounded-r-[4px] bg-chart-1 transition-[width] duration-500" style={{ width: `max(${pct * 0.78}%, ${d.value > 0 ? '3px' : '0px'})` }} />
                <span className="shrink-0 text-xs font-medium text-slate-700 tabular">{d.display}</span>
              </span>
            </button>
            {hover === d.key && d.detail && <Tooltip d={d} className="top-full left-36 mt-0.5" />}
          </li>
        );
      })}
    </ul>
  );
}

/** Vertical columns over time. The latest column is labelled; hover shows any column's value. */
export function ColumnChart({ data, height = 180 }: { data: Datum[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  const ticks = max > 0 ? [1, 0.5, 0] : [0];
  return (
    <div>
      <div className="relative flex gap-[2px] border-b border-slate-200" style={{ height }}>
        {ticks.map((t) => (
          <div key={t} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-100" style={{ bottom: `${t * 100}%` }} aria-hidden />
        ))}
        {data.map((d, i) => {
          const pct = max ? (d.value / max) * 100 : 0;
          const labelled = hover === i || (hover === null && i === data.length - 1);
          return (
            <div key={d.key} className="relative flex flex-1 flex-col items-center justify-end"
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              {labelled && d.value > 0 && (
                <span className="mb-1 text-[11px] font-medium text-slate-700 tabular">{d.display}</span>
              )}
              <button
                type="button"
                aria-label={`${d.label}: ${d.display}`}
                onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                className={cn('w-full max-w-10 cursor-default rounded-t-[4px] transition-[height,background-color] duration-500', hover === i ? 'bg-[#1a6bc7]' : 'bg-chart-1')}
                style={{ height: `${Math.max(pct * 0.85, d.value > 0 ? 1.5 : 0)}%` }}
              />
              {hover === i && <Tooltip d={d} className="bottom-full mb-6" />}
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-[2px]">
        {data.map((d) => <span key={d.key} className="flex-1 text-center text-[11px] text-slate-500">{d.label}</span>)}
      </div>
    </div>
  );
}

/** A plain table of the same data, for screen readers and for anyone who prefers numbers. */
export function ChartTable({ data, labelHeader, valueHeader }: { data: Datum[]; labelHeader: string; valueHeader: string }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-xs text-slate-500">
        <tr><th className="py-1.5 text-left font-medium">{labelHeader}</th><th className="py-1.5 text-right font-medium">{valueHeader}</th></tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {data.map((d) => (
          <tr key={d.key}><td className="py-1.5 text-slate-700">{d.label}</td><td className="py-1.5 text-right text-slate-900 tabular">{d.display}{d.detail ? <span className="ml-2 text-xs text-slate-500">{d.detail}</span> : null}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
