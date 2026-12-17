import { useState } from 'react';
import { CustomFieldInput } from '@/components/CustomFieldInput';
import { addressToForm, FieldInput, formToAddress, type AddressForm } from '@/components/records/FieldInput';
import { Button, Dialog, ErrorAlert, Field } from '@/components/ui';
import type { Address, ModuleMeta } from '@/lib/types';

export interface RuleAnswers { values: Record<string, unknown>; customFields: Record<string, unknown> }

/**
 * Asks for the fields a field rule makes mandatory (e.g. the lost reason when a lead is marked lost).
 * Returns form-shaped values for standard fields; addresses come back as API objects when `apiShape` is set.
 */
export function RuleFieldsDialog({
  meta, fields, title, description, record, onSubmit, onCancel, saving, error, apiShape,
}: {
  meta: ModuleMeta;
  fields: string[];
  title: string;
  description?: string;
  record?: Record<string, unknown> | null;
  onSubmit: (answers: RuleAnswers) => void;
  onCancel: () => void;
  saving?: boolean;
  error?: unknown;
  apiShape?: boolean;
}) {
  const standard = fields.filter((f) => !f.startsWith('customFields.')).map((f) => meta.fields.find((x) => x.name === f)).filter((f) => !!f);
  const custom = fields.filter((f) => f.startsWith('customFields.')).map((f) => meta.customFields.find((c) => `customFields.${c.apiName}` === f)).filter((c) => !!c);
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(standard.map((f) => [f.name, f.type === 'address' ? addressToForm((record?.[f.name] as Address | null) ?? null) : record?.[f.name] ?? null])));
  const [cf, setCf] = useState<Record<string, unknown>>(() => Object.fromEntries(custom.map((c) => [c.apiName, (record?.customFields as Record<string, unknown> | undefined)?.[c.apiName] ?? null])));
  const [missing, setMissing] = useState<string[]>([]);
  const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

  const submit = () => {
    const m = [
      ...standard.filter((f) => f.type !== 'address' && isEmpty(values[f.name])).map((f) => f.name),
      ...custom.filter((c) => isEmpty(cf[c.apiName])).map((c) => `customFields.${c.apiName}`),
    ];
    setMissing(m);
    if (m.length) return;
    const out = apiShape
      ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, standard.find((f) => f.name === k)?.type === 'address' ? formToAddress(v as AddressForm) : v]))
      : values;
    onSubmit({ values: out, customFields: cf });
  };

  return (
    <Dialog open onClose={onCancel} title={title} description={description}
      footer={<><Button variant="outline" onClick={onCancel}>Cancel</Button><Button loading={saving} onClick={submit}>Save</Button></>}>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {standard.map((f) => (
          <Field key={f.name} label={f.label} required error={missing.includes(f.name) ? `${f.label} is required` : undefined}>
            {(p) => <FieldInput field={f} control={p} value={values[f.name]} record={record} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} />}
          </Field>
        ))}
        {custom.map((c) => (
          <Field key={c.apiName} label={c.label} required error={missing.includes(`customFields.${c.apiName}`) ? `${c.label} is required` : undefined}>
            {(p) => <CustomFieldInput field={c} control={p} value={cf[c.apiName]} onChange={(v) => setCf((s) => ({ ...s, [c.apiName]: v }))} />}
          </Field>
        ))}
        <ErrorAlert error={error} />
      </form>
    </Dialog>
  );
}
