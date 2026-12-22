import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowLeft, CheckCircle2, Download, FileDown, FileSpreadsheet, FileUp, History, PauseCircle, PlayCircle, RotateCcw, ShieldCheck, Upload, XCircle,
} from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import {
  Badge, Button, Card, CardHeader, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, PageSkeleton, ProgressBar, Select, StatCard,
} from '@/components/ui';
import { api, ApiError, downloadFile } from '@/lib/api';
import { useModuleByPath, useModuleMeta } from '@/lib/meta';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { formatDate, formatDateTime } from '@/lib/format';
import type { ModuleMeta } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface ImportColumn {
  key: string; label: string; type: string; required: boolean; importable: boolean; matchable: boolean; options?: string[]; lookup?: string;
}
export interface ImportJob {
  id: string; module: string; fileName: string;
  status: 'MAPPING' | 'VALIDATED' | 'RUNNING' | 'INTERRUPTED' | 'DONE' | 'CANCELLED' | 'FAILED' | 'UNDONE';
  mode: Mode; matchField: string | null; headers: string[]; mapping: Record<string, string>;
  options: { blank: 'ignore' | 'clear'; dateOrder: 'DMY' | 'MDY' | 'YMD' };
  totalRows: number; processedRows: number; createdCount: number; updatedCount: number; skippedCount: number; failedCount: number;
  error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; undoneAt: string | null; createdByName?: string | null;
  /** The file's rows (result sheets, Undo) are kept until rowsKeptUntil, then removed (rowsPurgedAt). */
  rowsPurgedAt?: string | null; rowsKeptUntil?: string | null;
}
export interface CheckSummary { total: number; create: number; update: number; skip: number; failed: number; issues: { row: number; message: string }[]; moreIssues: boolean }
type Mode = 'CREATE' | 'UPDATE' | 'UPSERT';
interface FieldsResponse { module: string; importable: boolean; limits: { maxBytes: number; maxRows: number }; columns: ImportColumn[] }

const STATUS: Record<ImportJob['status'], { label: string; tone: 'slate' | 'brand' | 'green' | 'amber' | 'red' }> = {
  MAPPING: { label: 'Not started', tone: 'slate' }, VALIDATED: { label: 'Checked', tone: 'brand' }, RUNNING: { label: 'Importing', tone: 'brand' },
  INTERRUPTED: { label: 'Stopped', tone: 'amber' }, DONE: { label: 'Done', tone: 'green' }, CANCELLED: { label: 'Cancelled', tone: 'slate' },
  FAILED: { label: 'Failed', tone: 'red' }, UNDONE: { label: 'Undone', tone: 'slate' },
};

/** Spreadsheets saved by Excel on Windows are often not UTF-8: read UTF-8 when the bytes allow it, else Windows-1252. */
export function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** A CSV with the importable fields as column names, mandatory ones first. */
export function templateCsv(columns: ImportColumn[]): string {
  const cols = columns.filter((c) => c.importable).sort((a, b) => Number(b.required) - Number(a.required));
  const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return `\ufeff${cols.map((c) => cell(c.label)).join(',')}\r\n`;
}

/** Mandatory fields no column goes to (they block adding records). */
export function missingRequired(columns: ImportColumn[], mapping: Record<string, string>, mode: Mode): ImportColumn[] {
  if (mode === 'UPDATE') return [];
  const used = new Set(Object.values(mapping));
  return columns.filter((c) => c.required && !used.has(c.key));
}

/** /:modulePath/import: bring records in from a CSV file. */
export function ImportPage() {
  const { modulePath } = useParams();
  const summary = useModuleByPath(modulePath);
  const meta = useModuleMeta(summary.data?.module);
  if (summary.known && !summary.data) return <NotFoundPage />;
  if (!meta.data) return meta.error ? <div className="p-6"><ErrorAlert error={meta.error} /></div> : <PageSkeleton />;
  return <Importer key={meta.data.module} meta={meta.data} />;
}

function Importer({ meta }: { meta: ModuleMeta }) {
  const [params, setParams] = useSearchParams();
  const jobId = params.get('job');
  const fields = useQuery({
    queryKey: ['imports', 'fields', meta.module],
    queryFn: ({ signal }) => api<FieldsResponse>(`/imports/fields/${meta.module}`, { signal }),
    enabled: meta.can.import,
  });
  const [upload, setUpload] = useState<{ job: ImportJob; sample: string[][]; suggested: Record<string, string> } | null>(null);
  const open = (id: string | null) => setParams(id ? { job: id } : {}, { replace: false });

  const back = <Link to={`/${meta.path}`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3.5" /> {meta.plural}</Link>;
  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <div className="mb-3">{back}</div>
      <PageHeader icon={<FileUp />} title={`Import ${meta.plural.toLowerCase()}`}
        description="Add or update records from a CSV or Excel file. Every row is checked before anything is saved, and an import can be undone." />
      {!meta.can.import ? (
        <Notice tone="amber" icon={<AlertTriangle />} title="Your profile does not allow imports">Ask an administrator to turn on Import for {meta.plural.toLowerCase()} in your profile.</Notice>
      ) : meta.features.lines ? (
        <Notice tone="slate" title={`${meta.plural} are created in the app`}>They carry line items, GST and document numbers, so they cannot be imported. You can still export them.</Notice>
      ) : !fields.data ? (
        fields.error ? <ErrorAlert error={fields.error} /> : <PageSkeleton />
      ) : jobId ? (
        <JobView key={jobId} meta={meta} jobId={jobId} columns={fields.data.columns}
          uploaded={upload?.job.id === jobId ? upload : null} onNew={() => { setUpload(null); open(null); }} />
      ) : (
        <UploadStep meta={meta} fields={fields.data} onUploaded={(u) => { setUpload(u); open(u.job.id); }} onOpen={open} />
      )}
    </div>
  );
}

// ───────────── 1. Upload ─────────────

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ACCEPT = `.csv,text/csv,.txt,.xlsx,${XLSX_TYPE}`;

function UploadStep({ meta, fields, onUploaded, onOpen }: {
  meta: ModuleMeta; fields: FieldsResponse;
  onUploaded: (u: { job: ImportJob; sample: string[][]; suggested: Record<string, string> }) => void; onOpen: (id: string) => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const history = useQuery({ queryKey: ['imports', 'list', meta.module], queryFn: ({ signal }) => api<ImportJob[]>('/imports', { query: { module: meta.module }, signal }) });
  const send = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > fields.limits.maxBytes) throw new Error('The file is larger than 10 MB. Split it into smaller files');
      if (/\.xls$/i.test(file.name)) throw new Error('This is an old .xls file. In Excel: File → Save as → Excel Workbook (.xlsx) or CSV UTF-8');
      if (!/\.(csv|txt|xlsx)$/i.test(file.name)) throw new Error('Choose a CSV or Excel (.xlsx) file');
      const bytes = await file.arrayBuffer();
      // Excel files go up as they are and are read on the server; CSV is decoded here (UTF-8 or Windows-1252).
      const raw = /\.xlsx$/i.test(file.name) ? { data: bytes, type: XLSX_TYPE } : { data: decodeCsv(bytes), type: 'text/csv' };
      return api<{ job: ImportJob; sample: string[][]; suggested: Record<string, string> }>('/imports', {
        method: 'POST', query: { module: meta.module, fileName: file.name }, raw,
      });
    },
    onSuccess: onUploaded,
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not read the file', 'error'),
  });
  const pick = (files: FileList | null) => { const f = files?.[0]; if (f) send.mutate(f); };
  const [gettingTemplate, setGettingTemplate] = useState(false);
  const slug = meta.plural.toLowerCase().replace(/\s+/g, '-');
  const excelTemplate = async () => {
    setGettingTemplate(true);
    try {
      await downloadFile(`/imports/template/${meta.module}`, `${slug}-template.xlsx`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not download the template', 'error');
    } finally {
      setGettingTemplate(false);
    }
  };
  const csvTemplate = () => {
    const blob = new Blob([templateCsv(fields.columns)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-template.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files); }}
          className={cn('grid place-items-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
            dragging ? 'border-brand-400 bg-brand-50/60' : 'border-slate-200 bg-slate-50/50')}>
          <Upload className="mb-3 size-8 text-slate-400" aria-hidden />
          <p className="font-medium text-slate-800">Drop a CSV or Excel file here</p>
          <p className="mt-1 text-sm text-slate-500">Up to {fields.limits.maxRows.toLocaleString('en-IN')} rows and 10 MB. The first line names the columns; from Excel, the first sheet is read.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button onClick={() => input.current?.click()} loading={send.isPending}><FileUp className="size-4" /> Choose file</Button>
            <Button variant="outline" onClick={excelTemplate} loading={gettingTemplate}><FileSpreadsheet className="size-4" /> Excel template</Button>
            <Button variant="ghost" onClick={csvTemplate}><FileDown className="size-4" /> CSV template</Button>
          </div>
          <input ref={input} type="file" accept={ACCEPT} className="hidden" aria-label="CSV or Excel file" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
        </div>
        <ul className="mt-4 grid gap-1.5 text-xs text-slate-500 sm:grid-cols-2">
          <li>• Dates like 31/03/2027, 2027-03-31 or 31-Mar-2027; amounts like ₹1,25,000.</li>
          <li>• Owners by email or name; accounts and other links by name or Record ID.</li>
          <li>• Picklists match ignoring case: “pre qualified” is Pre-Qualified.</li>
          <li>• To update records, include the Record ID column from an export.</li>
        </ul>
      </Card>

      <Card>
        <CardHeader title="Recent imports" icon={<History />} />
        {history.error ? <ErrorAlert error={history.error} className="mx-5 mb-4" /> : !history.data?.length ? (
          <p className="px-5 pb-5 text-sm text-slate-500">No imports into {meta.plural.toLowerCase()} yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.data.map((j) => (
              <li key={j.id}>
                <button type="button" onClick={() => onOpen(j.id)} className="flex w-full cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-left hover:bg-slate-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-800">{j.fileName}</span>
                    <span className="block text-xs text-slate-500">{formatDateTime(j.createdAt)}{j.createdByName ? ` · ${j.createdByName}` : ''} · {j.totalRows.toLocaleString('en-IN')} rows</span>
                  </span>
                  <span className="text-xs text-slate-500">{j.createdCount} added · {j.updatedCount} updated · {j.failedCount} failed</span>
                  <Badge tone={STATUS[j.status].tone}>{STATUS[j.status].label}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ───────────── 2–4. Map, check, run ─────────────

function JobView({ meta, jobId, columns, uploaded, onNew }: {
  meta: ModuleMeta; jobId: string; columns: ImportColumn[];
  uploaded: { job: ImportJob; sample: string[][]; suggested: Record<string, string> } | null; onNew: () => void;
}) {
  const [summary, setSummary] = useState<CheckSummary | null>(null);
  const [editing, setEditing] = useState(true);
  const job = useQuery({
    queryKey: ['imports', 'job', jobId],
    queryFn: ({ signal }) => api<ImportJob>(`/imports/${jobId}`, { signal }),
    initialData: uploaded?.job,
    refetchInterval: (q) => (q.state.data?.status === 'RUNNING' ? 1000 : false),
  });
  if (job.error) return <ErrorAlert error={job.error} />;
  if (!job.data) return <PageSkeleton />;
  const j = job.data;
  const started = !['MAPPING', 'VALIDATED'].includes(j.status);
  if (started) return <RunStep meta={meta} job={j} onNew={onNew} />;
  if (summary && !editing) return <ReviewStep meta={meta} job={j} summary={summary} onBack={() => setEditing(true)} />;
  return (
    <MapStep meta={meta} job={j} columns={columns} sample={uploaded?.sample ?? []} suggested={uploaded?.suggested}
      onChecked={(s) => { setSummary(s); setEditing(false); }} onNew={onNew} />
  );
}

const MODES: { id: Mode; title: string; text: string }[] = [
  { id: 'CREATE', title: 'Add new records', text: 'Every row becomes a new record.' },
  { id: 'UPDATE', title: 'Update existing records', text: 'Rows that match a record update it; the rest are skipped.' },
  { id: 'UPSERT', title: 'Add and update', text: 'Rows that match a record update it; the rest are added.' },
];

function MapStep({ meta, job, columns, sample, suggested, onChecked, onNew }: {
  meta: ModuleMeta; job: ImportJob; columns: ImportColumn[]; sample: string[][]; suggested?: Record<string, string>;
  onChecked: (s: CheckSummary) => void; onNew: () => void;
}) {
  const qc = useQueryClient();
  const initial = Object.keys(job.mapping ?? {}).length ? job.mapping : suggested ?? {};
  const [mapping, setMapping] = useState<Record<string, string>>(initial);
  const [mode, setMode] = useState<Mode>(job.mode);
  const [matchField, setMatchField] = useState<string>(job.matchField ?? (Object.values(initial).includes('recordNo') ? 'recordNo' : ''));
  const [dateOrder, setDateOrder] = useState(job.options.dateOrder);
  const [blank, setBlank] = useState(job.options.blank);
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const used = new Set(Object.values(mapping));
  const matchChoices = columns.filter((c) => c.matchable && used.has(c.key));
  const missing = missingRequired(columns, mapping, mode);
  const needsMatch = mode !== 'CREATE' && !matchField;

  const check = useMutation({
    mutationFn: () => api<{ job: ImportJob; summary: CheckSummary }>(`/imports/${job.id}`, {
      method: 'PUT',
      body: {
        mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v && (byKey.get(v)?.importable || v === matchField))),
        mode, matchField: matchField || null, options: { dateOrder, blank },
      },
    }),
    onSuccess: (r) => { qc.setQueryData(['imports', 'job', job.id], r.job); onChecked(r.summary); },
  });

  const setColumn = (index: number, key: string) => setMapping((m) => {
    const next = { ...m };
    if (key) next[String(index)] = key; else delete next[String(index)];
    if (matchField && !Object.values(next).includes(matchField)) setMatchField('');
    return next;
  });
  const sampleOf = (i: number) => sample.map((r) => r[i] ?? '').filter((v) => v.trim()).slice(0, 2);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={job.fileName} description={`${job.totalRows.toLocaleString('en-IN')} rows · ${job.headers.length} columns. Choose the field each column fills.`}
          icon={<FileUp />} actions={<Button variant="ghost" size="sm" onClick={onNew}>Choose another file</Button>} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-y border-slate-100 bg-slate-50/60 text-left text-xs text-slate-500">
              <tr><th className="px-5 py-2 font-medium">Column in the file</th><th className="px-3 py-2 font-medium">Sample</th><th className="px-5 py-2 font-medium">Field</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {job.headers.map((h, i) => {
                const current = mapping[String(i)] ?? '';
                return (
                  <tr key={i} className={cn(!current && 'bg-slate-50/40')}>
                    <td className="px-5 py-2.5 font-medium text-slate-800">{h || <span className="text-slate-400">Column {i + 1}</span>}</td>
                    <td className="max-w-56 truncate px-3 py-2.5 text-xs text-slate-500">{sampleOf(i).join(' · ') || '—'}</td>
                    <td className="px-5 py-2">
                      <Select aria-label={`Field for ${h || `column ${i + 1}`}`} value={current} onChange={(e) => setColumn(i, e.target.value)} className="w-full max-w-72">
                        <option value="">Don’t import</option>
                        <optgroup label="Find records by">
                          {columns.filter((c) => !c.importable && c.matchable).map((c) => (
                            <option key={c.key} value={c.key} disabled={used.has(c.key) && current !== c.key}>{c.label}</option>
                          ))}
                        </optgroup>
                        <optgroup label="Fields">
                          {columns.filter((c) => c.importable).map((c) => (
                            <option key={c.key} value={c.key} disabled={used.has(c.key) && current !== c.key}>{c.label}{c.required ? ' *' : ''}</option>
                          ))}
                        </optgroup>
                      </Select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="space-y-5 p-5">
        <fieldset>
          <legend className="mb-2 text-[13px] font-medium text-slate-700">What should the import do?</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {MODES.map((m) => (
              <label key={m.id} className={cn('flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors', mode === m.id ? 'border-brand-300 bg-brand-50/50 ring-1 ring-brand-200' : 'border-slate-200 hover:bg-slate-50')}>
                <input type="radio" name="import-mode" className="mt-0.5 accent-brand-600" checked={mode === m.id} onChange={() => setMode(m.id)} />
                <span><span className="block text-sm font-medium text-slate-800">{m.title}</span><span className="block text-xs text-slate-500">{m.text}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label={mode === 'CREATE' ? 'Skip rows that already exist, by' : 'Find the record to update by'} required={mode !== 'CREATE'}
            hint={matchChoices.length ? 'The Record ID is the safest: it never changes.' : 'Map a column to the Record ID or a field such as Email first.'}
            error={needsMatch && check.isError ? 'Choose a field' : undefined}>
            {(p) => (
              <Select {...p} value={matchField} onChange={(e) => setMatchField(e.target.value)}>
                <option value="">{mode === 'CREATE' ? 'Don’t check' : 'Choose a field'}</option>
                {matchChoices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Dates in the file" hint="2027-03-31 always works.">
            {(p) => (
              <Select {...p} value={dateOrder} onChange={(e) => setDateOrder(e.target.value as typeof dateOrder)}>
                <option value="DMY">Day first: 31/03/2027</option>
                <option value="MDY">Month first: 03/31/2027</option>
                <option value="YMD">Year first: 2027/03/31</option>
              </Select>
            )}
          </Field>
          {mode !== 'CREATE' && (
            <Field label="Empty cells, when updating">
              {(p) => (
                <Select {...p} value={blank} onChange={(e) => setBlank(e.target.value as typeof blank)}>
                  <option value="ignore">Leave the field as it is</option>
                  <option value="clear">Clear the field</option>
                </Select>
              )}
            </Field>
          )}
        </div>
        {missing.length > 0 && (
          <Notice tone="amber" icon={<AlertTriangle />} title="Mandatory fields without a column">
            New records need {missing.map((c) => c.label).join(', ')}. Map a column to {missing.length === 1 ? 'it' : 'each'}, or only update existing records.
          </Notice>
        )}
        {check.error && <ErrorAlert error={check.error} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => setMapping({})}>Clear mapping</Button>
          <Button onClick={() => check.mutate()} loading={check.isPending} disabled={!used.size || missing.length > 0 || needsMatch}>
            <ShieldCheck className="size-4" /> Check {job.totalRows.toLocaleString('en-IN')} rows
          </Button>
        </div>
      </Card>
      <p className="text-center text-xs text-slate-400">Nothing is saved until you start the import. {meta.plural} you cannot see are never matched or changed.</p>
    </div>
  );
}

function ReviewStep({ meta, job, summary, onBack }: { meta: ModuleMeta; job: ImportJob; summary: CheckSummary; onBack: () => void }) {
  const qc = useQueryClient();
  const start = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${job.id}/start`, { method: 'POST' }),
    onSuccess: (j) => { qc.setQueryData(['imports', 'job', job.id], j); void qc.invalidateQueries({ queryKey: ['imports', 'list', meta.module] }); },
  });
  const ready = summary.create + summary.update;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Will be added" value={summary.create.toLocaleString('en-IN')} tone="green" icon={<CheckCircle2 />} />
        <StatCard label="Will be updated" value={summary.update.toLocaleString('en-IN')} tone="brand" icon={<RotateCcw />} />
        <StatCard label="Will be skipped" value={summary.skip.toLocaleString('en-IN')} tone="sky" icon={<PauseCircle />} />
        <StatCard label="Have problems" value={summary.failed.toLocaleString('en-IN')} tone={summary.failed ? 'rose' : 'sky'} icon={<XCircle />} />
      </div>
      <Card>
        <CardHeader title={summary.issues.length ? 'What needs attention' : 'Every row is ready'} icon={summary.issues.length ? <AlertTriangle /> : <CheckCircle2 />}
          description={summary.issues.length ? `Rows with problems are left out; fix them in the file and import it again. ${summary.moreIssues ? `Showing the first ${summary.issues.length}.` : ''}` : 'Nothing in the file needs fixing.'} />
        {summary.issues.length > 0 && (
          <div className="max-h-96 overflow-y-auto border-t border-slate-100">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500"><tr><th className="w-20 px-5 py-2 font-medium">Line</th><th className="px-3 py-2 font-medium">Problem</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {summary.issues.map((i, n) => <tr key={n}><td className="px-5 py-2 text-slate-500 tabular-nums">{i.row}</td><td className="px-3 py-2 text-slate-700">{i.message}</td></tr>)}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {start.error && <ErrorAlert error={start.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onBack}><ArrowLeft className="size-4" /> Change mapping</Button>
        <Button onClick={() => start.mutate()} loading={start.isPending} disabled={!ready}>
          <PlayCircle className="size-4" /> Import {ready.toLocaleString('en-IN')} row{ready === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}

export type RowStatus = 'CREATED' | 'UPDATED' | 'SKIPPED' | 'FAILED';
export interface ResultRow { rowNumber: number; status: RowStatus; message: string | null; recordId: string | null; recordNo: string | null; cells: string[] }
interface RowsPage { headers: string[]; items: ResultRow[]; nextAfter: number | null }
interface Outcome { status: RowStatus; label: string; tone: 'green' | 'brand' | 'sky' | 'rose'; icon: ReactNode; title: string; text: string; empty: string }

const OUTCOMES: Outcome[] = [
  { status: 'CREATED', label: 'Added', tone: 'green', icon: <CheckCircle2 />, title: 'Added rows', text: 'Each row and the record it became.', empty: 'No row added a record.' },
  { status: 'UPDATED', label: 'Updated', tone: 'brand', icon: <RotateCcw />, title: 'Updated rows', text: 'Each row and the record it updated. The record’s timeline shows the values before.', empty: 'No row updated a record.' },
  { status: 'SKIPPED', label: 'Skipped', tone: 'sky', icon: <PauseCircle />, title: 'Skipped rows', text: 'Not imported on purpose: the record exists already, or there was none to update.', empty: 'No row was skipped.' },
  { status: 'FAILED', label: 'Failed', tone: 'rose', icon: <XCircle />, title: 'Failed rows', text: 'Not imported because of a problem in the row. Download them, fix the cells and import that file again.', empty: 'No row failed.' },
];
export const countOf = (job: ImportJob, s: RowStatus) =>
  s === 'CREATED' ? job.createdCount : s === 'UPDATED' ? job.updatedCount : s === 'SKIPPED' ? job.skippedCount : job.failedCount;

const CARD_TONES = { green: 'bg-emerald-50 text-emerald-600', brand: 'bg-brand-50 text-brand-600', sky: 'bg-sky-50 text-sky-600', rose: 'bg-rose-50 text-rose-600' };
const RING = { green: 'ring-emerald-300', brand: 'ring-brand-300', sky: 'ring-sky-300', rose: 'ring-rose-300' };

function OutcomeCard({ outcome, count, selected, onClick, disabled = false }: { outcome: Outcome; count: number; selected: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={disabled ? undefined : selected} disabled={disabled}
      className={cn('cursor-pointer rounded-xl border border-slate-200/80 bg-white p-4 text-left shadow-card transition-shadow hover:shadow-pop focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default disabled:hover:shadow-card',
        selected && ['ring-2', RING[outcome.tone]])}>
      <span className="flex items-start justify-between gap-3">
        <span className="text-[13px] font-medium text-slate-500">{outcome.label}</span>
        <span className={cn('grid size-8 place-items-center rounded-lg [&>svg]:size-4', count || outcome.status === 'CREATED' ? CARD_TONES[outcome.tone] : 'bg-slate-50 text-slate-400')}>{outcome.icon}</span>
      </span>
      <span className="mt-1 block text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">{count.toLocaleString('en-IN')}</span>
      {!disabled && <span className="mt-1 block text-xs text-brand-600">{selected ? 'Hide rows' : 'See rows'}</span>}
    </button>
  );
}

/** The file's rows with one result: line, reason, the record, and the row as it was in the file. */
function ResultRows({ meta, job, outcome }: { meta: ModuleMeta; job: ImportJob; outcome: Outcome }) {
  const toast = useToast();
  const running = job.status === 'RUNNING';
  const rows = useInfiniteQuery({
    queryKey: ['imports', 'rows', job.id, outcome.status, running ? job.processedRows : 'final'],
    queryFn: ({ pageParam, signal }) => api<RowsPage>(`/imports/${job.id}/rows`, { query: { status: outcome.status, after: pageParam, limit: 100 }, signal }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextAfter ?? undefined,
    placeholderData: keepPreviousData,
  });
  const headers = rows.data?.pages[0]?.headers ?? job.headers;
  const items = rows.data?.pages.flatMap((p) => p.items) ?? [];
  const count = countOf(job, outcome.status);
  const withReason = outcome.status === 'SKIPPED' || outcome.status === 'FAILED';
  const download = () => downloadFile(`/imports/${job.id}/problems?status=${outcome.status}`,
    `${job.fileName.replace(/\.(csv|txt|xlsx)$/i, '')}-${outcome.label.toLowerCase()}.csv`).catch((e: unknown) => toast(e instanceof ApiError ? e.message : 'Could not download', 'error'));

  return (
    <Card>
      <CardHeader title={`${outcome.title} (${count.toLocaleString('en-IN')})`} description={outcome.text} icon={outcome.icon}
        actions={count > 0 ? <Button variant="outline" size="sm" onClick={download}><Download className="size-4" /> Download sheet</Button> : undefined} />
      {rows.error ? <ErrorAlert error={rows.error} className="mx-5 mb-4" /> : !rows.data ? (
        <p className="px-5 pb-5 text-sm text-slate-500">Loading rows…</p>
      ) : !items.length ? (
        <p className="px-5 pb-5 text-sm text-slate-500">{outcome.empty}</p>
      ) : (
        <>
          <div className="max-h-[28rem] overflow-auto border-t border-slate-100">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs whitespace-nowrap text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Line</th>
                  {withReason && <th className="px-3 py-2 font-medium">Reason</th>}
                  <th className="px-3 py-2 font-medium">Record</th>
                  {headers.map((h, i) => <th key={i} className="border-l border-slate-100 px-3 py-2 font-medium">{h || `Column ${i + 1}`}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((r) => (
                  <tr key={r.rowNumber} className="align-top">
                    <td className="px-4 py-2 text-slate-500 tabular-nums">{r.rowNumber}</td>
                    {withReason && (
                      <td className={cn('min-w-72 max-w-md px-3 py-2', outcome.status === 'FAILED' ? 'text-rose-700' : 'text-slate-700')}>{r.message ?? '—'}</td>
                    )}
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.recordId && r.recordNo
                        ? <Link to={`/${meta.path}/${r.recordId}`} className="font-mono text-xs text-brand-700 hover:underline">{r.recordNo}</Link>
                        : <span className="text-slate-400">—</span>}
                    </td>
                    {headers.map((_, i) => <td key={i} className="max-w-56 truncate border-l border-slate-50 px-3 py-2 text-slate-600" title={r.cells[i] ?? ''}>{r.cells[i] ?? ''}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">
            <span>Showing {items.length.toLocaleString('en-IN')} of {count.toLocaleString('en-IN')}</span>
            {rows.hasNextPage && <Button variant="ghost" size="sm" onClick={() => void rows.fetchNextPage()} loading={rows.isFetchingNextPage}>Load more</Button>}
          </div>
        </>
      )}
    </Card>
  );
}

function RunStep({ meta, job, onNew }: { meta: ModuleMeta; job: ImportJob; onNew: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [confirmUndo, setConfirmUndo] = useState(false);
  // The rows behind one of the counts: failed first, then skipped, when there are any.
  const [shown, setShown] = useState<RowStatus | null>(job.rowsPurgedAt ? null : job.failedCount ? 'FAILED' : job.skippedCount ? 'SKIPPED' : null);
  const refresh = (j: ImportJob) => { qc.setQueryData(['imports', 'job', job.id], j); void qc.invalidateQueries({ queryKey: ['imports', 'list', meta.module] }); };
  const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : 'Something went wrong', 'error');
  const resume = useMutation({ mutationFn: () => api<ImportJob>(`/imports/${job.id}/start`, { method: 'POST' }), onSuccess: refresh, onError: fail });
  const cancel = useMutation({ mutationFn: () => api<ImportJob>(`/imports/${job.id}/cancel`, { method: 'POST' }), onSuccess: refresh, onError: fail });
  const undo = useMutation({
    mutationFn: () => api<{ job: ImportJob; removed: number; kept: number }>(`/imports/${job.id}/undo`, { method: 'POST' }),
    onSuccess: (r) => {
      refresh(r.job);
      setConfirmUndo(false);
      void qc.invalidateQueries({ queryKey: ['records', meta.module] });
      toast(`${r.removed} record${r.removed === 1 ? '' : 's'} moved to the recycle bin${r.kept ? `; ${r.kept} changed since the import kept` : ''}`, 'success');
    },
    onError: fail,
  });
  const problems = job.failedCount + job.skippedCount;
  const pct = job.totalRows ? (job.processedRows / job.totalRows) * 100 : 0;
  const s = STATUS[job.status];
  const running = job.status === 'RUNNING';

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 truncate font-medium text-slate-800">{job.fileName}</p>
          <Badge tone={s.tone} dot={running}>{s.label}</Badge>
        </div>
        <ProgressBar value={pct} tone={job.status === 'DONE' ? 'green' : job.status === 'INTERRUPTED' ? 'amber' : 'brand'} label="Import progress" />
        <p className="mt-2 text-sm text-slate-500">
          {job.processedRows.toLocaleString('en-IN')} of {job.totalRows.toLocaleString('en-IN')} rows
          {running ? ' · you can leave this page; the import carries on' : ''}
          {job.finishedAt ? ` · finished ${formatDateTime(job.finishedAt)}` : ''}
        </p>
        {job.status === 'INTERRUPTED' && (
          <Notice tone="amber" icon={<AlertTriangle />} title="The import stopped" className="mt-4"
            action={<Button size="sm" onClick={() => resume.mutate()} loading={resume.isPending}><PlayCircle className="size-4" /> Resume</Button>}>
            {job.error ?? 'The server restarted while it ran.'} Resuming carries on from the next row; no row is imported twice.
          </Notice>
        )}
        {job.rowsPurgedAt ? (
          <Notice tone="slate" className="mt-4" title="Row details removed">
            The file’s rows were removed on {formatDate(job.rowsPurgedAt)}, as they are some time after every import. The counts stay; the records it made are not affected.
          </Notice>
        ) : job.rowsKeptUntil && job.status !== 'UNDONE' ? (
          <p className="mt-1 text-xs text-slate-500">The file’s rows{job.createdCount > 0 ? ' and Undo' : ''} are kept until {formatDate(job.rowsKeptUntil)}.</p>
        ) : null}
        {job.status === 'UNDONE' && <Notice tone="slate" className="mt-4" title="This import was undone">The records it added went to the recycle bin. Records it updated keep their new values; their history shows the old ones.</Notice>}
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label={job.rowsPurgedAt ? 'Rows by result' : 'Rows by result: choose one to see them'}>
        {OUTCOMES.map((o) => (
          <OutcomeCard key={o.status} outcome={o} count={countOf(job, o.status)} selected={shown === o.status} disabled={!!job.rowsPurgedAt}
            onClick={() => setShown((s) => (s === o.status ? null : o.status))} />
        ))}
      </div>
      {shown && !job.rowsPurgedAt && <ResultRows meta={meta} job={job} outcome={OUTCOMES.find((o) => o.status === shown)!} />}

      <div className="flex flex-wrap justify-end gap-2">
        {running && <Button variant="outline" onClick={() => cancel.mutate()} loading={cancel.isPending}>Stop import</Button>}
        {problems > 0 && !running && !job.rowsPurgedAt && (
          <Button variant="outline" onClick={() => downloadFile(`/imports/${job.id}/problems`, `${job.fileName.replace(/\.(csv|txt|xlsx)$/i, '')}-problems.csv`).catch(fail)}>
            <Download className="size-4" /> Rows not imported ({problems.toLocaleString('en-IN')})
          </Button>
        )}
        {['DONE', 'CANCELLED', 'INTERRUPTED'].includes(job.status) && job.createdCount > 0 && meta.can.delete && !job.rowsPurgedAt && (
          <Button variant="outline" onClick={() => setConfirmUndo(true)}><RotateCcw className="size-4" /> Undo import</Button>
        )}
        {!running && <Button variant="ghost" onClick={onNew}>Import another file</Button>}
        <Button onClick={() => navigate(`/${meta.path}`)}>Go to {meta.plural.toLowerCase()}</Button>
      </div>

      <Dialog open={confirmUndo} onClose={() => setConfirmUndo(false)} title="Undo this import?"
        description={`The ${job.createdCount.toLocaleString('en-IN')} record${job.createdCount === 1 ? '' : 's'} it added go to the recycle bin, unless someone has changed them since.`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmUndo(false)}>Keep them</Button>
          <Button variant="destructive" onClick={() => undo.mutate()} loading={undo.isPending}>Undo import</Button>
        </>}>
        <p className="px-5 py-4 text-sm text-slate-600">Records the import updated keep their new values. You can restore removed records from the recycle bin.</p>
      </Dialog>
      {job.status === 'DONE' && job.createdCount + job.updatedCount === 0 && (
        <EmptyState title="Nothing was imported">Download the rows that were not imported to see why, fix them, and import the file again.</EmptyState>
      )}
    </div>
  );
}
