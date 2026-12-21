import { ArrowDownUp, Download, FileDown, FileUp, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Button, Dialog, Menu, MenuItem, Notice } from '@/components/ui';
import { ApiError, downloadFile } from '@/lib/api';
import type { FilterCondition, ModuleMeta } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Today's date in India, for file names. */
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** The export URL: the list's filters and sort, and the columns asked for (every visible field when left out). */
export function exportPath(meta: Pick<ModuleMeta, 'module'>, opts: { conditions: FilterCondition[]; sort?: string; columns?: string[] }): string {
  const q = new URLSearchParams();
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
  const canImport = meta.can.import && !meta.features.lines;
  if (!canImport && !meta.can.export) return null;
  return (
    <>
      <Menu button={(toggle, open) => (
        <Button variant="outline" size="sm" onClick={toggle} aria-expanded={open} aria-haspopup="menu" aria-label="Import or export">
          <ArrowDownUp className="size-4" /><span className="hidden sm:inline">Import / Export</span>
        </Button>
      )}>
        {(close) => (
          <>
            {canImport && <MenuItem icon={<FileUp />} onClick={() => { close(); navigate(`/${meta.path}/import`); }} hint="CSV">Import {meta.plural.toLowerCase()}</MenuItem>}
            {meta.can.export && <MenuItem icon={<FileDown />} onClick={() => { close(); setExporting(true); }} hint="CSV">Export {meta.plural.toLowerCase()}</MenuItem>}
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
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadFile(exportPath(meta, { conditions, sort, columns: which === 'list' ? columns : undefined }),
        `${meta.plural.toLowerCase().replace(/\s+/g, '-')}-${today()}.csv`);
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
  return (
    <Dialog open onClose={onClose} title={`Export ${meta.plural.toLowerCase()}`}
      description={total !== undefined ? `${total.toLocaleString('en-IN')} record${total === 1 ? '' : 's'} in this view, with its filters and sort` : 'The records in this view, with its filters and sort'}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={download} loading={busy} disabled={total === 0}><Download className="size-4" /> Download CSV</Button>
      </>}>
      <div className="space-y-3 px-5 py-4">
        {option('list', `Columns in this list (${columns.length})`, 'In the order the list shows them. The Record ID comes first, so the file can update these records by import.')}
        {option('all', 'All fields', 'Every field you can see, including custom fields and addresses split into parts.')}
        <Notice tone="slate" icon={<ShieldCheck />} title="Only what you may see">
          Records outside your access and fields hidden from your profile are never exported. Exports are recorded in the audit log.
        </Notice>
      </div>
    </Dialog>
  );
}
