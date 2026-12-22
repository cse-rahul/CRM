import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { LookupInput } from '@/components/records/LookupInput';
import { useToast } from '@/components/Toast';
import { Button, Checkbox, Dialog, ErrorAlert, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import type { RecordRow } from '@/lib/types';

/** Convert a lead into an account (new or existing), a contact and, optionally, a deal. */
export function LeadConvertDialog({ lead, open, onClose }: { lead: RecordRow; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const company = (lead.company as string | null) || (lead.name as string);
  const [useExisting, setUseExisting] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [createDeal, setCreateDeal] = useState(true);
  const [dealName, setDealName] = useState(`${company} deal`);
  const [amount, setAmount] = useState('');
  const [closingDate, setClosingDate] = useState('');

  const convert = useMutation({
    mutationFn: () => api<{ accountId: string; contactId: string; dealId: string | null }>(`/leads/${lead.id}/convert`, {
      method: 'POST',
      body: {
        ...(useExisting && accountId ? { accountId } : {}),
        ...(createDeal ? { deal: { name: dealName.trim(), ...(amount ? { amount } : {}), ...(closingDate ? { closingDate } : {}) } } : {}),
      },
    }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      toast('Lead converted');
      onClose();
      navigate(r.dealId ? `/deals/${r.dealId}` : `/contacts/${r.contactId}`);
    },
  });

  const submit = (e: FormEvent) => { e.preventDefault(); convert.mutate(); };
  const fe = convert.error instanceof ApiError ? convert.error.fieldErrors() : {};
  const placed = createDeal ? ['deal.name', 'deal.amount', 'deal.closingDate'] : [];
  const valid = (!useExisting || !!accountId) && (!createDeal || !!dealName.trim()) && (!amount || /^\d{1,12}(\.\d{1,2})?$/.test(amount));

  return (
    <Dialog open={open} onClose={onClose} title={`Convert ${String(lead.name)}`}>
      <form onSubmit={submit} className="space-y-4 px-5 py-4">
        <div className="space-y-2 rounded-md border border-slate-200 p-3">
          <p className="text-sm font-medium text-slate-900">Account</p>
          <label className="flex items-center gap-2 text-sm"><input type="radio" className="accent-brand-600" checked={!useExisting} onChange={() => setUseExisting(false)} /> Create new account “{company}”</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" className="accent-brand-600" checked={useExisting} onChange={() => setUseExisting(true)} /> Add to an existing account</label>
          {useExisting && <LookupInput target="ACCOUNT" path="accounts" value={accountId} onChange={(id) => setAccountId(id)} placeholder="Find account" />}
        </div>
        <p className="text-sm text-slate-600">A contact <strong>{String(lead.name)}</strong> is created under the account.</p>
        <div className="space-y-3 rounded-md border border-slate-200 p-3">
          <Checkbox label="Create a deal" checked={createDeal} onChange={(e) => setCreateDeal(e.target.checked)} />
          {createDeal && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Deal name" required error={fe['deal.name']} className="sm:col-span-2">{(p) => <Input {...p} value={dealName} onChange={(e) => setDealName(e.target.value)} />}</Field>
              <Field label="Amount (₹)" error={fe['deal.amount'] ?? (amount && !/^\d{1,12}(\.\d{1,2})?$/.test(amount) ? 'Use an amount like 150000 or 1500.50' : undefined)}>{(p) => <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />}</Field>
              <Field label="Closing date" error={fe['deal.closingDate']}>{(p) => <Input {...p} type="date" value={closingDate} onChange={(e) => setClosingDate(e.target.value)} />}</Field>
            </div>
          )}
        </div>
        {(!Object.keys(fe).length || Object.keys(fe).some((k) => !placed.includes(k))) && <ErrorAlert error={convert.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={convert.isPending} disabled={!valid}>Convert</Button>
        </div>
      </form>
    </Dialog>
  );
}
