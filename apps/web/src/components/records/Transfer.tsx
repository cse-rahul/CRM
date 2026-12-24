import { ArrowDownUp, Download, FileDown, FileSpreadsheet, FileText, FileUp, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Button, Dialog, Menu, MenuItem, Notice } from '@/components/ui';
import { ApiError, downloadFile } from '@/lib/api';
import { buttonOn } from '@/lib/fields';
import type { FilterCondition, ModuleMeta } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Today's date in India, for file names. */
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export type ExportFormat = 'xlsx' | 'csv';

/** The export URL: the list's filters and sort, the columns asked for (every visible field when left out), and the file type (CSV when left out). */
export function exportPath(meta: Pick<ModuleMeta, 'module'>, opts: { conditions: FilterCondition[]; sort?: string; columns?: string[]; format?: ExportFormat }): string {
  const q = new URLSearchParams();
  if (opts.format === 'xlsx') q.set('format', 'xlsx');
  if (opts.conditions.length) q.set('filter', JSON.stringify(opts.conditions));
  if (opts.sort) q.set('sort', opts.sort);
  if (opts.columns?.length) q.set('columns', opts.columns.join(','));
  const s = q.toString();
  return `/exports/${meta.module}${s ? `?${s}` : ''}`;
}

/** List toolbar: Import and Export, for people whose profile allows them. */
export function TransferMenu({ meta, conditions, sort, columns, total }: {
  meta: ModuleMeta; conditions: FilterCondition[]; sort: string; columns: string[]; total?: number;
}) {
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const canImport = meta.can.import && !meta.features.lines && buttonOn(meta, 'import');
  const canExport = meta.can.export && buttonOn(meta, 'export');
  if (!canImport && !canExport) return null;
  return (
    <>
      <Menu button={(toggle, open) => (
        <Button variant="outline" size="sm" onClick={toggle} aria-expanded={open} aria-haspopup="menu" aria-label="Import or export">
          <ArrowDownUp className="size-4" /><span className="hidden sm:inline">Import / Export</span>
        </Button>
      )}>
        {(close) => (
          <>
            {canImport && <MenuItem icon={<FileUp />} onClick={() => { close(); navigate(`/${meta.path}/import`); }} hint="Excel, CSV">Import {meta.plural.toLowerCase()}</MenuItem>}
            {canExport && <MenuItem icon={<FileDown />} onClick={() => { close(); setExporting(true); }} hint="Excel, CSV">Export {meta.plural.toLowerCase()}</MenuItem>}
          </>
        )}
      </Menu>
      {exporting && <ExportDialog meta={meta} conditions={conditions} sort={sort} columns={columns} total={total} onClose={() => setExporting(false)} />}
    </>
  );
}

export function ExportDialog({ meta, conditions, sort, columns, total, onClose }: {
  meta: ModuleMeta; conditions: FilterCondition[]; sort: string; columns: string[]; total?: number; onClose: () => void;
}) {
  const toast = useToast();
  const [which, setWhich] = useState<'list' | 'all'>('list');
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadFile(exportPath(meta, { conditions, sort, columns: which === 'list' ? columns : undefined, format }),
        `${meta.plural.toLowerCase().replace(/\s+/g, '-')}-${today()}.${format}`);
      toast(`${meta.plural} exported`, 'success');
      onClose();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not export', 'error');
    } finally {
      setBusy(false);
    }
  };
  const option = (id: 'list' | 'all', title: string, text: string) => (
    <label className={cn('flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors', which === id ? 'border-brand-300 bg-brand-50/50 ring-1 ring-brand-200' : 'border-slate-200 hover:bg-slate-50')}>
      <input type="radio" name="export-columns" className="mt-0.5 accent-brand-600" checked={which === id} onChange={() => setWhich(id)} />
      <span><span className="block text-sm font-medium text-slate-800">{title}</span><span className="block text-xs text-slate-500">{text}</span></span>
    </label>
  );
  const fileType = (id: ExportFormat, icon: ReactNode, title: string, text: string) => (
    <label className={cn('flex flex-1 cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-400', format === id ? 'border-brand-300 bg-brand-50/50 ring-1 ring-brand-200' : 'border-slate-200 hover:bg-slate-50')}>
      <input type="radio" name="export-format" className="sr-only" checked={format === id} onChange={() => setFormat(id)} />
      <span className={cn('mt-0.5 [&>svg]:size-5', format === id ? 'text-brand-600' : 'text-slate-400')} aria-hidden>{icon}</span>
      <span><span className="block text-sm font-medium text-slate-800">{title}</span><span className="block text-xs text-slate-500">{text}</span></span>
    </label>
  );
  return (
    <Dialog open onClose={onClose} title={`Export ${meta.plural.toLowerCase()}`}
      description={total !== undefined ? `${total.toLocaleString('en-IN')} record${total === 1 ? '' : 's'} in this view, with its filters and sort` : 'The records in this view, with its filters and sort'}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={download} loading={busy} disabled={total === 0}><Download className="size-4" /> Download {format === 'xlsx' ? 'Excel' : 'CSV'}</Button>
      </>}>
      <div className="space-y-3 px-5 py-4">
        <fieldset>
          <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">File type</legend>
          <div className="flex flex-col gap-2 sm:flex-row">
            {fileType('xlsx', <FileSpreadsheet />, 'Excel (.xlsx)', 'Numbers and dates you can sort and total')}
            {fileType('csv', <FileText />, 'CSV', 'Plain text, for other software')}
          </div>
        </fieldset>
        <p className="pt-1 text-xs font-medium uppercase tracking-wide text-slate-500">Columns</p>
        {option('list', `Columns in this list (${columns.length})`, 'In the order the list shows them. The Record ID comes first, so the file can update these records by import.')}
        {option('all', 'All fields', 'Every field you can see, including custom fields and addresses split into parts.')}
        <Notice tone="slate" icon={<ShieldCheck />} title="Only what you may see">
          Records outside your access and fields hidden from your profile are never exported. Exports are recorded in the audit log.
        </Notice>
      </div>
    </Dialog>
  );
}
