import { validateGstin } from '@crm/gst';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CustomFieldInput } from '@/components/CustomFieldInput';
import { Button, Card, CardHeader, ErrorAlert, Field, Input, Select, Spinner } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { STATE_OPTIONS } from '@/lib/format';
import { useCustomFields } from '@/lib/queries';
import type { Account, Address } from '@/lib/types';

interface AddressForm { line1: string; line2: string; city: string; stateCode: string; pincode: string }

interface FormState {
  name: string;
  gstin: string;
  pan: string;
  industry: string;
  website: string;
  phone: string;
  billingStateCode: string;
  creditLimit: string;
  billingAddress: AddressForm;
  customFields: Record<string, unknown>;
}

const EMPTY_ADDRESS: AddressForm = { line1: '', line2: '', city: '', stateCode: '', pincode: '' };

function fromAccount(a?: Account): FormState {
  const addr = a?.billingAddress;
  return {
    name: a?.name ?? '',
    gstin: a?.gstin ?? '',
    pan: a?.pan ?? '',
    industry: a?.industry ?? '',
    website: a?.website ?? '',
    phone: a?.phone ?? '',
    billingStateCode: a?.billingStateCode ?? '',
    creditLimit: a?.creditLimit ?? '',
    billingAddress: addr ? { line1: addr.line1, line2: addr.line2 ?? '', city: addr.city, stateCode: addr.stateCode, pincode: addr.pincode } : EMPTY_ADDRESS,
    customFields: { ...(a?.customFields ?? {}) },
  };
}

const GSTIN_ERRORS: Record<string, string> = {
  FORMAT: 'A GSTIN has 15 characters, e.g. 27AAPFU0939F1ZV',
  STATE_CODE: 'The first two digits are not a GST state code',
  CHECKSUM: 'The last character does not match; check for a typo',
};

const nullIfEmpty = (s: string) => (s.trim() === '' ? null : s.trim());

function toAddress(a: AddressForm): Address | null {
  if (!a.line1.trim() && !a.city.trim() && !a.pincode.trim()) return null;
  return {
    line1: a.line1.trim(),
    ...(a.line2.trim() ? { line2: a.line2.trim() } : {}),
    city: a.city.trim(),
    stateCode: a.stateCode,
    pincode: a.pincode.trim(),
    country: 'IN',
  };
}

/** The request body: every standard field the user can write, plus custom fields that are not read-only. */
function toBody(f: FormState, writable: (field: string) => boolean, customWritable: Set<string>) {
  const all: Record<string, unknown> = {
    name: f.name.trim(),
    gstin: nullIfEmpty(f.gstin.toUpperCase()),
    pan: nullIfEmpty(f.pan.toUpperCase()),
    industry: nullIfEmpty(f.industry),
    website: nullIfEmpty(f.website),
    phone: nullIfEmpty(f.phone),
    billingStateCode: nullIfEmpty(f.billingStateCode),
    creditLimit: nullIfEmpty(f.creditLimit),
    billingAddress: toAddress(f.billingAddress),
  };
  const body = Object.fromEntries(Object.entries(all).filter(([k]) => writable(k)));
  const cf = Object.fromEntries(Object.entries(f.customFields).filter(([k]) => customWritable.has(k)));
  return { ...body, customFields: cf };
}

/** Only what changed, so read-only fields and untouched values are never sent. */
function diff(next: Record<string, unknown>, prev: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === 'customFields') {
      const changed = diff(v as Record<string, unknown>, (prev.customFields ?? {}) as Record<string, unknown>);
      if (Object.keys(changed).length) out.customFields = changed;
    } else if (JSON.stringify(v ?? null) !== JSON.stringify(prev[k] ?? null)) {
      out[k] = v;
    }
  }
  return out;
}

export function AccountFormPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { fieldAccess } = useAuth();
  const fields = useCustomFields('ACCOUNT');

  const existing = useQuery({
    queryKey: ['accounts', id],
    queryFn: ({ signal }) => api<Account>(`/accounts/${id}`, { signal }),
    enabled: isEdit,
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
  });

  const [form, setForm] = useState<FormState>(() => fromAccount());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(!isEdit);

  useEffect(() => {
    if (existing.data && !loaded) {
      setForm(fromAccount(existing.data));
      setLoaded(true);
    }
  }, [existing.data, loaded]);

  const access = (f: string) => fieldAccess('ACCOUNT', f);
  const writable = (f: string) => access(f) === 'WRITE';
  const customWritable = useMemo(() => new Set((fields.data ?? []).filter((f) => !f.readOnly).map((f) => f.apiName)), [fields.data]);

  const save = useMutation({
    mutationFn: async (f: FormState) => {
      const body = toBody(f, writable, customWritable);
      if (!isEdit) return api<Account>('/accounts', { method: 'POST', body });
      const prev = toBody(fromAccount(existing.data), writable, customWritable);
      const changes = diff(body, prev);
      if (!Object.keys(changes).length) return existing.data!;
      return api<Account>(`/accounts/${id}`, { method: 'PATCH', body: changes, headers: { 'If-Match': `"${existing.data!.version}"` } });
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(['accounts', saved.id], saved);
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      navigate(`/accounts/${saved.id}`, { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    },
  });

  if (isEdit && existing.error instanceof ApiError && existing.error.status === 404) return <NotFoundPage />;
  if ((isEdit && !loaded) || fields.isPending) return <Spinner className="m-8" />;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setAddr = (key: keyof AddressForm, value: string) => setForm((f) => ({ ...f, billingAddress: { ...f.billingAddress, [key]: value } }));

  const onGstinBlur = () => {
    if (!form.gstin.trim()) return setErrors(({ gstin: _, ...rest }) => rest);
    const r = validateGstin(form.gstin);
    if (!r.valid) return setErrors((e) => ({ ...e, gstin: GSTIN_ERRORS[r.error] ?? 'Invalid GSTIN' }));
    // The GSTIN fixes PAN and state; fill them in when they are empty or disagree.
    setForm((f) => ({
      ...f,
      gstin: r.gstin,
      pan: writable('pan') ? r.pan : f.pan,
      billingStateCode: writable('billingStateCode') ? r.stateCode : f.billingStateCode,
      billingAddress: f.billingAddress.stateCode ? f.billingAddress : { ...f.billingAddress, stateCode: r.stateCode },
    }));
    setErrors(({ gstin: _, ...rest }) => rest);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!form.name.trim()) local.name = 'Name is required';
    if (form.gstin.trim()) {
      const r = validateGstin(form.gstin);
      if (!r.valid) local.gstin = GSTIN_ERRORS[r.error] ?? 'Invalid GSTIN';
    }
    if (form.pan.trim() && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan.trim().toUpperCase())) local.pan = 'A PAN looks like ABCDE1234F';
    if (form.creditLimit.trim() && !/^\d{1,12}(\.\d{1,2})?$/.test(form.creditLimit.trim())) local.creditLimit = 'Use an amount like 500000 or 500000.00';
    if (toAddress(form.billingAddress)) {
      const a = form.billingAddress;
      if (!a.line1.trim()) local['billingAddress.line1'] = 'Required';
      if (!a.city.trim()) local['billingAddress.city'] = 'Required';
      if (!a.stateCode) local['billingAddress.stateCode'] = 'Required';
      if (!/^\d{6}$/.test(a.pincode.trim())) local['billingAddress.pincode'] = '6 digits';
    }
    for (const f of fields.data ?? []) {
      const v = form.customFields[f.apiName];
      if (f.required && !f.readOnly && (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length))) {
        local[`customFields.${f.apiName}`] = `${f.label} is required`;
      }
    }
    setErrors(local);
    if (!Object.keys(local).length) save.mutate(form);
  };

  const conflict = save.error instanceof ApiError && save.error.status === 409 && save.error.code === 'STALE_VERSION';
  const textField = (key: 'name' | 'gstin' | 'pan' | 'industry' | 'website' | 'phone' | 'creditLimit', label: string, extra: Record<string, unknown> = {}) =>
    access(key) !== 'HIDDEN' && (
      <Field label={label} error={errors[key]} required={key === 'name'}>
        {(p) => <Input {...p} {...extra} disabled={!writable(key)} value={form[key]} onChange={(e) => set(key, e.target.value)} />}
      </Field>
    );

  return (
    <div className="mx-auto max-w-3xl">
      <Link to={isEdit ? `/accounts/${id}` : '/accounts'} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" aria-hidden /> {isEdit ? existing.data?.name : 'Accounts'}
      </Link>
      <h1 className="mb-6 text-xl font-semibold text-slate-900">{isEdit ? 'Edit account' : 'New account'}</h1>

      <form onSubmit={submit} noValidate className="space-y-6">
        <Card>
          <CardHeader title="Company" />
          <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
            <div className="sm:col-span-2">{textField('name', 'Name', { autoFocus: !isEdit, maxLength: 200 })}</div>
            {textField('gstin', 'GSTIN', { onBlur: onGstinBlur, maxLength: 15, className: 'font-mono uppercase', placeholder: '27AAPFU0939F1ZV' })}
            {textField('pan', 'PAN', { maxLength: 10, className: 'font-mono uppercase' })}
            {access('billingStateCode') !== 'HIDDEN' && (
              <Field label="State (place of supply)" error={errors.billingStateCode} hint="Decides CGST+SGST or IGST on invoices.">
                {(p) => (
                  <Select {...p} disabled={!writable('billingStateCode')} value={form.billingStateCode} onChange={(e) => set('billingStateCode', e.target.value)}>
                    <option value="">—</option>
                    {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
                  </Select>
                )}
              </Field>
            )}
            {textField('industry', 'Industry', { maxLength: 100 })}
            {textField('phone', 'Phone', { type: 'tel', maxLength: 30 })}
            {textField('website', 'Website', { type: 'url', placeholder: 'https://' })}
            {textField('creditLimit', 'Credit limit (₹)', { inputMode: 'decimal' })}
          </div>
        </Card>

        {access('billingAddress') !== 'HIDDEN' && (
          <Card>
            <CardHeader title="Billing address" />
            <fieldset disabled={!writable('billingAddress')} className="grid gap-4 px-5 py-4 sm:grid-cols-2">
              <Field label="Address line 1" error={errors['billingAddress.line1']} className="sm:col-span-2">
                {(p) => <Input {...p} value={form.billingAddress.line1} onChange={(e) => setAddr('line1', e.target.value)} />}
              </Field>
              <Field label="Address line 2" className="sm:col-span-2">
                {(p) => <Input {...p} value={form.billingAddress.line2} onChange={(e) => setAddr('line2', e.target.value)} />}
              </Field>
              <Field label="City" error={errors['billingAddress.city']}>
                {(p) => <Input {...p} value={form.billingAddress.city} onChange={(e) => setAddr('city', e.target.value)} />}
              </Field>
              <Field label="PIN code" error={errors['billingAddress.pincode']}>
                {(p) => <Input {...p} inputMode="numeric" maxLength={6} value={form.billingAddress.pincode} onChange={(e) => setAddr('pincode', e.target.value.replace(/\D/g, ''))} />}
              </Field>
              <Field label="State" error={errors['billingAddress.stateCode']}>
                {(p) => (
                  <Select {...p} value={form.billingAddress.stateCode} onChange={(e) => setAddr('stateCode', e.target.value)}>
                    <option value="">—</option>
                    {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </Select>
                )}
              </Field>
            </fieldset>
          </Card>
        )}

        {!!fields.data?.length && (
          <Card>
            <CardHeader title="Additional fields" />
            <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
              {fields.data.map((f) => (
                <Field
                  key={f.apiName}
                  label={f.label}
                  required={f.required}
                  error={errors[`customFields.${f.apiName}`]}
                  hint={f.type === 'FORMULA' ? 'Calculated automatically' : undefined}
                  className={f.type === 'TEXTAREA' || f.type === 'MULTI_PICKLIST' ? 'sm:col-span-2' : undefined}
                >
                  {(p) => (
                    <CustomFieldInput
                      field={f}
                      control={p}
                      value={form.customFields[f.apiName]}
                      onChange={(v) => setForm((s) => ({ ...s, customFields: { ...s.customFields, [f.apiName]: v } }))}
                    />
                  )}
                </Field>
              ))}
            </div>
          </Card>
        )}

        {conflict ? (
          <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Someone else changed this account while you were editing.{' '}
            <Button variant="link" className="h-auto text-amber-900 underline" onClick={() => { setLoaded(false); save.reset(); void existing.refetch(); }}>
              Load their version
            </Button>{' '}
            (your unsaved changes will be lost).
          </div>
        ) : (
          save.error && !Object.keys(errors).length && <ErrorAlert error={save.error} />
        )}
        {save.error && Object.keys(errors).length > 0 && (
          <p role="alert" className="text-sm text-red-700">Please fix the highlighted fields.</p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => navigate(-1)}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{isEdit ? 'Save changes' : 'Create account'}</Button>
        </div>
      </form>
    </div>
  );
}
