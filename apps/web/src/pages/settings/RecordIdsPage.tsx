import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button, Card, ErrorAlert, Input, Notice, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

export interface RecordIdSetting {
  module: string; label: string; plural: string;
  prefix: string; padding: number; nextNumber: number; next: string; issued: number;
}

/** The ID the next record gets: prefix, then the number padded to at least `padding` digits (never cut). */
export function previewId(prefix: string, padding: number, seq: number): string {
  const digits = String(Math.max(1, Math.floor(seq) || 1));
  return prefix.toUpperCase() + (digits.length >= padding ? digits : digits.padStart(padding, '0'));
}

/** What the server will refuse, said before saving. */
export function prefixProblem(prefix: string): string | null {
  const p = prefix.trim().toUpperCase();
  if (!p) return 'Give a prefix';
  if (!/^[A-Z]/.test(p)) return 'Start with a letter';
  if (!/^[A-Z][A-Z0-9_/-]{0,9}$/.test(p)) return 'Use up to 10 letters, digits or - _ /';
  if (/\d$/.test(p)) return 'End with a letter or a symbol such as -';
  return null;
}

/** Settings → Record IDs: the prefix and digits of each module's IDs (LD-000123), and the next number. */
export function RecordIdsPage() {
  const q = useQuery({ queryKey: ['admin', 'record-ids'], queryFn: ({ signal }) => api<RecordIdSetting[]>('/admin/record-ids', { signal }) });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader icon={<Hash />} title="Record IDs"
        description="Every record gets an ID the moment it is created, such as LD-000123 for a lead. People can search for it, quote it, and use it to update records by import." />
      <Notice tone="slate" icon={<ShieldCheck />} title="IDs never change and are never reused" className="mb-5">
        The database gives each record its ID when the record is saved, so no form, import or integration can skip or repeat one. A record keeps its ID
        for good: a new prefix or number of digits applies to records created from now on. The next number can move forward, never back.
      </Notice>
      <ErrorAlert error={q.error} />
      {!q.data ? <Spinner label="Loading record IDs" /> : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-slate-100 bg-slate-50/60 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Module</th>
                <th className="px-3 py-2.5 font-medium">Prefix</th>
                <th className="px-3 py-2.5 font-medium">Digits</th>
                <th className="px-3 py-2.5 font-medium">Next number</th>
                <th className="px-3 py-2.5 font-medium">Next ID</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.data.map((s) => <SettingRow key={s.module} setting={s} others={q.data.filter((o) => o.module !== s.module)} />)}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

function SettingRow({ setting, others }: { setting: RecordIdSetting; others: RecordIdSetting[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [prefix, setPrefix] = useState(setting.prefix);
  const [padding, setPadding] = useState(setting.padding);
  const [next, setNext] = useState(String(setting.nextNumber));
  useEffect(() => { setPrefix(setting.prefix); setPadding(setting.padding); setNext(String(setting.nextNumber)); }, [setting]);

  const nextNumber = Number(next);
  const clash = others.find((o) => o.prefix === prefix.trim().toUpperCase());
  const problem = prefixProblem(prefix) ?? (clash ? `${clash.plural} use this prefix` : null)
    ?? (!Number.isInteger(nextNumber) || nextNumber < setting.nextNumber ? `At least ${setting.nextNumber}` : null);
  const dirty = prefix.trim().toUpperCase() !== setting.prefix || padding !== setting.padding || nextNumber !== setting.nextNumber;

  const save = useMutation({
    mutationFn: () => api<RecordIdSetting>(`/admin/record-ids/${setting.module}`, {
      method: 'PUT',
      body: { prefix: prefix.trim().toUpperCase(), padding, ...(nextNumber !== setting.nextNumber ? { nextNumber } : {}) },
    }),
    onSuccess: (saved) => {
      qc.setQueryData<RecordIdSetting[]>(['admin', 'record-ids'], (all) => all?.map((s) => (s.module === saved.module ? saved : s)));
      toast(`${setting.plural}: the next ID is ${saved.next}`, 'success');
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not save', 'error'),
  });

  return (
    <tr className="align-top">
      <td className="px-4 py-3">
        <p className="font-medium text-slate-800">{setting.plural}</p>
        <p className="text-xs text-slate-500">{setting.issued ? `${setting.issued.toLocaleString('en-IN')} IDs given` : 'No records yet'}</p>
      </td>
      <td className="px-3 py-3">
        <Input aria-label={`${setting.plural} prefix`} value={prefix} maxLength={10} className="w-28 font-mono uppercase"
          onChange={(e) => setPrefix(e.target.value.toUpperCase())} aria-invalid={!!problem || undefined} />
        {problem && <p className="mt-1 max-w-48 text-xs text-red-600">{problem}</p>}
      </td>
      <td className="px-3 py-3">
        <Select aria-label={`${setting.plural} digits`} value={padding} onChange={(e) => setPadding(Number(e.target.value))} className="w-20">
          {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </td>
      <td className="px-3 py-3">
        <Input aria-label={`${setting.plural} next number`} type="number" min={setting.nextNumber} value={next} className="w-28"
          onChange={(e) => setNext(e.target.value)} />
      </td>
      <td className="px-3 py-3 pt-5 font-mono text-[13px] text-slate-700">{previewId(prefix || setting.prefix, padding, nextNumber || setting.nextNumber)}</td>
      <td className="px-4 py-3 text-right">
        <Button size="sm" variant={dirty ? 'default' : 'outline'} disabled={!dirty || !!problem} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
      </td>
    </tr>
  );
}
