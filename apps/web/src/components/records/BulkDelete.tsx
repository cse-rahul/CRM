import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button, Dialog, Notice } from '@/components/ui';
import { api } from '@/lib/api';
import type { ModuleMeta } from '@/lib/types';

interface Failure { id: string; title: string; message: string }

/**
 * Delete the selected records, a few at a time. Each goes through the record's own delete, so the same permission and
 * rules apply as on its detail page (an issued invoice, a product with stock, …); the ones refused are listed.
 */
export function BulkDeleteButton({ meta, ids, titleOf, onDone }: {
  meta: ModuleMeta; ids: string[]; titleOf: (id: string) => string; onDone: (deleted: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [failures, setFailures] = useState<Failure[]>([]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const run = useMutation({
    mutationFn: async () => {
      const deleted: string[] = [];
      const failed: Failure[] = [];
      const queue = [...ids];
      const worker = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          try {
            await api(`/${meta.path}/${id}`, { method: 'DELETE' });
            deleted.push(id);
          } catch (e) {
            failed.push({ id, title: titleOf(id), message: e instanceof Error ? e.message : 'Could not delete' });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
      return { deleted, failed };
    },
    onSuccess: async ({ deleted, failed }) => {
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      onDone(deleted);
      const noun = (n: number) => `${n} ${(n === 1 ? meta.label : meta.plural).toLowerCase()}`;
      if (deleted.length) toast(`Deleted ${noun(deleted.length)}`);
      if (failed.length) setFailures(failed);
      else setOpen(false);
    },
  });

  if (!meta.can.delete || !ids.length) return null;
  const close = () => { if (!run.isPending) { setOpen(false); setFailures([]); } };
  return (
    <>
      <Button variant="outline" size="sm" className="text-red-700 hover:bg-red-50" onClick={() => { setFailures([]); run.reset(); setOpen(true); }}>
        <Trash2 className="size-4" /> Delete {ids.length}
      </Button>
      <Dialog open={open} onClose={close}
        title={failures.length ? 'Some records were not deleted' : `Delete ${ids.length} ${(ids.length === 1 ? meta.label : meta.plural).toLowerCase()}?`}
        footer={failures.length
          ? <Button onClick={close}>Close</Button>
          : <><Button variant="outline" onClick={close} disabled={run.isPending}>Cancel</Button><Button variant="destructive" loading={run.isPending} onClick={() => run.mutate()}>Delete</Button></>}>
        <div className="space-y-3 px-5 py-4 text-sm text-slate-600">
          {failures.length ? (
            <>
              <Notice tone="amber">These {failures.length} could not be deleted; the rest were.</Notice>
              <ul className="max-h-64 space-y-1.5 overflow-auto">
                {failures.map((f) => <li key={f.id}><span className="font-medium text-slate-900">{f.title}</span>: {f.message}</li>)}
              </ul>
            </>
          ) : (
            <p>Deleted records leave the lists, reports and search. Records that cannot be deleted (for example an issued invoice) are skipped and listed.</p>
          )}
        </div>
      </Dialog>
    </>
  );
}
