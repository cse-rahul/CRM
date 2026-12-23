import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Dialog, ErrorAlert, Field, Input, Select, type BadgeTone } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCalendarDate } from '@/lib/format';
import type { DocLine, RecordRow } from '@/lib/types';

export const COVERAGE_TYPES = ['Warranty', 'AMC', 'Subscription', 'Support'] as const;
export type CoverageType = (typeof COVERAGE_TYPES)[number];

export interface Coverage { coverageType: CoverageType | null; coverageStart: string | null; coverageEnd: string | null }

/** The last day of a cover that starts on `start` and runs `months` months: 20-Dec-2026 + 36 months → 19-Dec-2029. */
export function coverEnd(start: string, months: number): string {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const total = m - 1 + months;
  const ty = y + Math.floor(total / 12);
  const tm = total % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(ty, tm, Math.min(d, lastDay)) - 86_400_000);
  return end.toISOString().slice(0, 10);
}

/** "Warranty 20-Dec-2026 to 19-Dec-2029", or "Warranty, start date pending". */
export function coverageText(c: { coverageType?: string | null; coverageStart?: string | null; coverageEnd?: string | null }): string | null {
  if (!c.coverageType) return null;
  if (!c.coverageStart && !c.coverageEnd) return `${c.coverageType}, dates pending`;
  return `${c.coverageType} ${c.coverageStart ? formatCalendarDate(c.coverageStart) : '(start pending)'}${c.coverageEnd ? ` to ${formatCalendarDate(c.coverageEnd)}` : ''}`;
}

/**
 * Type, start and end of a line's cover. Picking a start on a warranty fills the end from the product's warranty
 * months, unless an end was typed by hand.
 */
export function CoverageFields({ value, onChange, disabled, warrantyMonths, label, compact }: {
  value: Coverage;
  onChange: (c: Coverage) => void;
  disabled?: boolean;
  warrantyMonths?: number | null;
  /** Prefix for the accessible names, e.g. "Line 2". */
  label: string;
  compact?: boolean;
}) {
  const suggest = (type: CoverageType | null, start: string | null) =>
    (type === 'Warranty' && start && warrantyMonths ? coverEnd(start, warrantyMonths) : null);
  const set = (next: Partial<Coverage>) => {
    const merged = { ...value, ...next };
    if (!merged.coverageType) return onChange({ coverageType: null, coverageStart: null, coverageEnd: null });
    // The end follows the start while it is still the suggested (or no) end.
    const wasSuggested = !value.coverageEnd || value.coverageEnd === suggest(value.coverageType, value.coverageStart);
    if (('coverageStart' in next || 'coverageType' in next) && !('coverageEnd' in next) && wasSuggested) {
      merged.coverageEnd = suggest(merged.coverageType, merged.coverageStart) ?? merged.coverageEnd;
    }
    onChange(merged);
  };
  const cls = compact ? 'h-7 py-0 text-xs' : undefined;
  return (
    <div className={compact ? 'flex flex-wrap items-center gap-1.5 text-xs text-slate-600' : 'grid grid-cols-1 gap-3 sm:grid-cols-3'}>
      {compact && <ShieldCheck className="size-3.5 text-slate-400" aria-hidden />}
      <Select aria-label={`${label} coverage`} disabled={disabled} className={compact ? `${cls} w-28` : undefined} value={value.coverageType ?? ''}
        onChange={(e) => set({ coverageType: (e.target.value || null) as CoverageType | null })}>
        <option value="">No cover</option>
        {COVERAGE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
      </Select>
      {value.coverageType && (
        <>
          <Input aria-label={`${label} coverage start`} type="date" disabled={disabled} className={compact ? `${cls} w-36` : undefined}
            value={value.coverageStart ?? ''} onChange={(e) => set({ coverageStart: e.target.value || null })} />
          {compact && <span>to</span>}
          <Input aria-label={`${label} coverage end`} type="date" disabled={disabled} className={compact ? `${cls} w-36` : undefined}
            min={value.coverageStart ?? undefined} value={value.coverageEnd ?? ''} onChange={(e) => set({ coverageEnd: e.target.value || null })} />
        </>
      )}
      {compact && value.coverageType === 'Warranty' && warrantyMonths ? <span className="text-slate-400">{warrantyMonths} months</span> : null}
    </div>
  );
}

export const coverageOf = (l: Partial<DocLine>): Coverage => ({
  coverageType: (l.coverageType as CoverageType | null | undefined) ?? null, coverageStart: l.coverageStart ?? null, coverageEnd: l.coverageEnd ?? null,
});

/** Set or change one invoice line's cover after the invoice is issued (the warranty often starts on delivery). */
export function CoverageDialog({ invoiceId, line, onClose }: { invoiceId: string; line: DocLine | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState<Coverage>(coverageOf(line ?? {}));
  useEffect(() => { if (line) setValue(coverageOf(line)); }, [line]);
  const save = useMutation({
    mutationFn: () => api<RecordRow>(`/invoices/${invoiceId}/lines/${line!.id}/coverage`, { method: 'PATCH', body: value }),
    onSuccess: async (inv) => {
      queryClient.setQueryData(['records', 'INVOICE', invoiceId], inv);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['records', 'INVOICE'] }), queryClient.invalidateQueries({ queryKey: ['coverage'] })]);
      toast('Coverage saved');
      onClose();
    },
  });
  return (
    <Dialog open={!!line} onClose={onClose} title="Warranty and coverage"
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-slate-600">
          <strong className="text-slate-900">{line?.description}</strong>. Start it from the delivery or the invoice date, as agreed with the customer.
          Amounts and tax on the invoice do not change.
        </p>
        <Field label="Coverage">{() => (
          <CoverageFields label="Line" value={value} onChange={setValue} warrantyMonths={line?.product?.warrantyMonths ?? null} />
        )}</Field>
        <ErrorAlert error={save.error} />
      </div>
    </Dialog>
  );
}

export const COVERAGE_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Dates pending', tone: 'slate' },
  active: { label: 'Active', tone: 'green' },
  due: { label: 'Due for renewal', tone: 'amber' },
  expired: { label: 'Expired', tone: 'red' },
  renewed: { label: 'Renewed', tone: 'sky' },
};

export function CoverageBadge({ status }: { status: string }) {
  const s = COVERAGE_STATUS[status] ?? { label: status, tone: 'slate' as BadgeTone };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}
