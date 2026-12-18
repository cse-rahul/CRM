import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ImagePlus, Repeat, Trash2, Upload, Truck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { OrgMark } from '@/components/AppShell';
import { useToast } from '@/components/Toast';
import { Button, Card, CardHeader, ErrorAlert, Field, Input, PageHeader, PageSkeleton, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { APP_NAME } from '@/lib/brand';

interface Organisation { id: string; slug: string; name: string; logoUrl: string | null; maxLogoBytes: number }

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
}

/** The organisation's own name and logo. The product name is fixed. */
export function OrganisationPage() {
  const { reload } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const org = useQuery({ queryKey: ['admin', 'organisation'], queryFn: ({ signal }) => api<Organisation>('/admin/organisation', { signal }) });
  const [name, setName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (org.data) setName(org.data.name); }, [org.data]);

  const done = async (o: Organisation, message: string) => {
    qc.setQueryData(['admin', 'organisation'], o);
    await reload();
    toast(message);
  };
  const saveName = useMutation({
    mutationFn: () => api<Organisation>('/admin/organisation', { method: 'PATCH', body: { name } }),
    onSuccess: (o) => done(o, 'Organisation name saved'),
  });
  const upload = useMutation({
    mutationFn: async (file: File) => api<Organisation>('/admin/organisation/logo', { method: 'PUT', body: { dataUrl: await readAsDataUrl(file) } }),
    onSuccess: (o) => done(o, 'Logo updated'),
  });
  const remove = useMutation({
    mutationFn: () => api<Organisation>('/admin/organisation/logo', { method: 'DELETE' }),
    onSuccess: (o) => done(o, 'Logo removed'),
  });

  if (org.isPending) return <PageSkeleton />;
  if (!org.data) return <ErrorAlert error={org.error} />;
  const o = org.data;
  const maxKb = Math.round(o.maxLogoBytes / 1024);

  const pick = (file: File | undefined) => {
    setFileError(null);
    if (!file) return;
    if (!TYPES.includes(file.type)) return setFileError('Choose a PNG, JPG or WebP image.');
    if (file.size > o.maxLogoBytes) return setFileError(`The logo must be at most ${maxKb} KB.`);
    upload.mutate(file);
  };
  const nameError = saveName.error instanceof ApiError ? saveName.error.fieldErrors().name : undefined;
  const trimmed = name.trim();

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Organisation" icon={<Building2 />} description={`Your organisation's name and logo, shown to everyone in your workspace. The product stays ${APP_NAME}.`} />

      <Card>
        <CardHeader title="Name" description="Shown in the sidebar, in emails such as invitations, and when someone picks a workspace at sign-in." />
        <form className="flex flex-wrap items-start gap-3 px-5 pb-5" onSubmit={(e) => { e.preventDefault(); saveName.mutate(); }}>
          <Field label="Organisation name" className="min-w-64 flex-1" error={nameError}>
            {(f) => <Input {...f} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Button type="submit" className="mt-6" loading={saveName.isPending} disabled={trimmed.length < 2 || trimmed === o.name}>Save</Button>
          <p className="w-full text-xs text-slate-500">Workspace ID <span className="font-mono">{o.slug}</span> does not change.</p>
          {!nameError && <ErrorAlert error={saveName.error} className="w-full" />}
        </form>
      </Card>

      <Card>
        <CardHeader title="Logo" icon={<ImagePlus />} description={`PNG, JPG or WebP, up to ${maxKb} KB. A square image at least 128 × 128 px looks best.`} />
        <div className="flex flex-wrap items-center gap-6 px-5 pb-5">
          <div className="flex items-center gap-3 rounded-xl bg-ink-950 px-4 py-3" aria-label="Preview in the sidebar">
            <OrgMark name={o.name} logoUrl={o.logoUrl} className="size-10" />
            <div className="min-w-0">
              <p className="max-w-48 truncate text-sm font-medium text-slate-100">{o.name}</p>
              <p className="text-[11px] text-slate-500">on {APP_NAME}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept={TYPES.join(',')} className="sr-only" aria-label="Logo file"
              onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
            <Button variant="outline" loading={upload.isPending} onClick={() => input.current?.click()}>
              <Upload className="size-4" /> {o.logoUrl ? 'Replace logo' : 'Upload logo'}
            </Button>
            {o.logoUrl && (
              <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()}>
                <Trash2 className="size-4" /> Remove
              </Button>
            )}
          </div>
        </div>
        {(fileError || upload.error || remove.error) && (
          <div className="px-5 pb-5">
            {fileError ? <p className="text-sm text-red-600" role="alert">{fileError}</p> : <ErrorAlert error={upload.error ?? remove.error} />}
          </div>
        )}
      </Card>
      <SubscriptionSettingsCard />
      <StockSettingsCard />
    </div>
  );
}

type SeatApplyOn = 'INVOICE_ISSUED' | 'PAYMENT_CONFIRMED';

/** When licences bought on an upsell, cross-sell or renewal reach the customer's subscription. */
function SubscriptionSettingsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', 'subscription-settings'], queryFn: ({ signal }) => api<{ seatApplyOn: SeatApplyOn }>('/admin/subscription-settings', { signal }) });
  const save = useMutation({
    mutationFn: (seatApplyOn: SeatApplyOn) => api<{ seatApplyOn: SeatApplyOn }>('/admin/subscription-settings', { method: 'PATCH', body: { seatApplyOn } }),
    onSuccess: (d) => { qc.setQueryData(['admin', 'subscription-settings'], d); toast('Saved'); },
  });
  return (
    <Card>
      <CardHeader title="Customer subscriptions" icon={<Repeat />} description="When added users and renewals reach a customer's subscription. Either way, the invoice is the record of the change." />
      <div className="px-5 pb-5">
        {q.error ? <ErrorAlert error={q.error} /> : (
          <Field label="Apply licences when">
            {(a) => <Select {...a} className="max-w-sm" value={q.data?.seatApplyOn ?? ''} disabled={!q.data || save.isPending} onChange={(e) => save.mutate(e.target.value as SeatApplyOn)}>
              <option value="INVOICE_ISSUED">The invoice is issued</option>
              <option value="PAYMENT_CONFIRMED">Payment on the invoice is confirmed</option>
            </Select>}
          </Field>
        )}
        {save.error && <div className="mt-3"><ErrorAlert error={save.error} /></div>}
      </div>
    </Card>
  );
}

type StockOutOn = 'DELIVERY' | 'INVOICE';

/** When goods (and their serial numbers) leave stock: on a delivery challan, or when the invoice is issued. */
function StockSettingsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', 'inventory-settings'], queryFn: ({ signal }) => api<{ stockOutOn: StockOutOn }>('/admin/inventory-settings', { signal }) });
  const save = useMutation({
    mutationFn: (stockOutOn: StockOutOn) => api<{ stockOutOn: StockOutOn }>('/admin/inventory-settings', { method: 'PATCH', body: { stockOutOn } }),
    onSuccess: (d) => { qc.setQueryData(['admin', 'inventory-settings'], d); toast('Saved'); },
  });
  return (
    <Card>
      <CardHeader title="Stock out" icon={<Truck />}
        description="When goods leave stock. A sales order line goes out only once: goods already delivered on a challan are not taken again by its invoice." />
      <div className="px-5 pb-5">
        {q.error ? <ErrorAlert error={q.error} /> : (
          <Field label="Take goods out of stock when" hint="With the invoice, serial numbers are picked in the issue dialog and shown on the invoice.">
            {(a) => <Select {...a} className="max-w-sm" value={q.data?.stockOutOn ?? ''} disabled={!q.data || save.isPending} onChange={(e) => save.mutate(e.target.value as StockOutOn)}>
              <option value="DELIVERY">A delivery challan is made</option>
              <option value="INVOICE">The invoice is issued</option>
            </Select>}
          </Field>
        )}
        {save.error && <div className="mt-3"><ErrorAlert error={save.error} /></div>}
      </div>
    </Card>
  );
}
