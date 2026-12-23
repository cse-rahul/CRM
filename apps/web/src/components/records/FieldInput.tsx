import { Checkbox, Input, Select, Textarea } from '@/components/ui';
import { CloudTenantSelect } from '@/components/records/cloudTenants';
import { toLocalInput } from '@/components/CustomFieldInput';
import { LookupInput } from '@/components/records/LookupInput';
import { STATE_OPTIONS } from '@/lib/format';
import { lookupText } from '@/lib/fields';
import { useWarehouses } from '@/components/records/features';
import { useMyEntities, usePipelines } from '@/lib/meta';
import type { Address, FieldMeta } from '@/lib/types';

type ControlProps = { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };

export interface AddressForm { line1: string; line2: string; city: string; stateCode: string; pincode: string }
export const EMPTY_ADDRESS: AddressForm = { line1: '', line2: '', city: '', stateCode: '', pincode: '' };

export function addressToForm(a: Address | null | undefined): AddressForm {
  return a ? { line1: a.line1 ?? '', line2: a.line2 ?? '', city: a.city ?? '', stateCode: a.stateCode ?? '', pincode: a.pincode ?? '' } : EMPTY_ADDRESS;
}

export function formToAddress(a: AddressForm | null | undefined): Address | null {
  if (!a || (!a.line1.trim() && !a.city.trim() && !a.pincode.trim() && !a.stateCode)) return null;
  return {
    line1: a.line1.trim(), ...(a.line2.trim() ? { line2: a.line2.trim() } : {}),
    city: a.city.trim(), stateCode: a.stateCode, pincode: a.pincode.trim(), country: 'IN',
  };
}

const ADDRESS_LABELS: Record<string, string> = { line1: 'Address line 1', line2: 'Address line 2', city: 'City', pincode: 'PIN code', stateCode: 'State', country: 'Country' };

function AddressInput({ value, onChange, disabled, errors, idBase }: {
  value: AddressForm; onChange: (v: AddressForm) => void; disabled?: boolean; errors: Record<string, string>; idBase: string;
}) {
  const set = (k: keyof AddressForm, v: string) => onChange({ ...value, [k]: v });
  const err = (k: string) => errors[k];
  return (
    <fieldset disabled={disabled} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <Input id={idBase} aria-label="Address line 1" placeholder="Address line 1" className="sm:col-span-2" aria-invalid={!!err('line1') || undefined} value={value.line1} onChange={(e) => set('line1', e.target.value)} />
      <Input aria-label="Address line 2" placeholder="Address line 2" className="sm:col-span-2" value={value.line2} onChange={(e) => set('line2', e.target.value)} />
      <Input aria-label="City" placeholder="City" aria-invalid={!!err('city') || undefined} value={value.city} onChange={(e) => set('city', e.target.value)} />
      <Input aria-label="PIN code" placeholder="PIN code" inputMode="numeric" maxLength={6} aria-invalid={!!err('pincode') || undefined} value={value.pincode} onChange={(e) => set('pincode', e.target.value.replace(/\D/g, ''))} />
      <Select aria-label="State" className="sm:col-span-2" aria-invalid={!!err('stateCode') || undefined} value={value.stateCode} onChange={(e) => set('stateCode', e.target.value)}>
        <option value="">State…</option>
        {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
      </Select>
      {Object.keys(errors).length > 0 && (
        <ul className="space-y-0.5 text-xs text-red-600 sm:col-span-2">
          {Object.entries(errors).map(([k, m]) => {
            const label = ADDRESS_LABELS[k];
            return <li key={k}>{label && !m.toLowerCase().startsWith(label.toLowerCase()) ? `${label}: ${m}` : m}</li>;
          })}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * Form control for a standard field, by type. Form values are kept as strings (amounts too) so nothing is
 * rounded on the way; the server validates and converts.
 */
export function FieldInput({
  field, value, onChange, control, record, errors = {}, onLookupPicked, pipelineId, values,
}: {
  /** The form's current values, for fields that depend on others (a tenant follows the end customer). */
  values?: Record<string, unknown>;
  field: FieldMeta;
  value: unknown;
  onChange: (v: unknown) => void;
  control: ControlProps;
  /** The record being edited, for lookup display text. */
  record?: Record<string, unknown> | null;
  errors?: Record<string, string>;
  onLookupPicked?: (field: FieldMeta, row: Record<string, unknown> | undefined) => void;
  /** Current pipeline, so the stage list can follow it. */
  pipelineId?: string | null;
}) {
  const disabled = field.readOnly;
  const text = value === null || value === undefined ? '' : String(value);
  const orNull = (s: string) => (s.trim() === '' ? null : s);
  const needsPipelines = field.type === 'lookup' && (field.lookup?.module === 'PIPELINE' || field.lookup?.module === 'PIPELINE_STAGE');
  const pipelines = usePipelines(needsPipelines);
  const entities = useMyEntities(field.type === 'lookup' && field.lookup?.module === 'ISSUING_ENTITY');
  const warehouses = useWarehouses(field.type === 'lookup' && field.lookup?.module === 'WAREHOUSE');

  switch (field.type) {
    case 'textarea':
      return <Textarea {...control} disabled={disabled} rows={4} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'integer':
      return <Input {...control} disabled={disabled} inputMode="numeric" value={text} onChange={(e) => onChange(orNull(e.target.value.replace(/\D/g, '')))} />;
    case 'currency': case 'percent': case 'quantity':
      return (
        <Input {...control} disabled={disabled} inputMode="decimal" placeholder={field.type === 'currency' ? '0.00' : undefined}
          value={text} onChange={(e) => onChange(orNull(e.target.value.replace(/[^\d.]/g, '')))} />
      );
    case 'date':
      return <Input {...control} type="date" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'datetime':
      // Shown in the browser's time zone, sent as an exact instant (ISO, UTC).
      return <Input {...control} type="datetime-local" disabled={disabled} value={text ? toLocalInput(text) : ''} onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />;
    case 'boolean':
      return <div className="pt-1.5"><Checkbox id={control.id} label="Yes" disabled={disabled} checked={value === true} onChange={(e) => onChange(e.target.checked)} /></div>;
    case 'picklist':
      return (
        <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
          <option value="">—None—</option>
          {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
          {/* A value since removed from the list stays on the record. */}
          {text && !(field.options ?? []).includes(text) && <option value={text}>{text} (no longer in the list)</option>}
        </Select>
      );
    case 'state':
      return (
        <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
          <option value="">—None—</option>
          {STATE_OPTIONS.map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
        </Select>
      );
    case 'email':
      return <Input {...control} type="email" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'phone':
      return <Input {...control} type="tel" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'url':
      return <Input {...control} type="text" inputMode="url" autoComplete="url" placeholder="www.example.com" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value.trim()))} />;
    case 'gstin':
      return <Input {...control} disabled={disabled} maxLength={15} className="font-mono uppercase" placeholder="27AAPFU0939F1ZV" value={text} onChange={(e) => onChange(orNull(e.target.value.toUpperCase()))} />;
    case 'pan':
      return <Input {...control} disabled={disabled} maxLength={10} className="font-mono uppercase" placeholder="ABCDE1234F" value={text} onChange={(e) => onChange(orNull(e.target.value.toUpperCase()))} />;
    case 'address':
      return <AddressInput idBase={control.id} disabled={disabled} value={(value as AddressForm) ?? EMPTY_ADDRESS} onChange={onChange} errors={errors} />;
    case 'lookup': {
      const lk = field.lookup!;
      if (lk.module === 'PIPELINE') {
        return (
          <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
            <option value="">Default pipeline</option>
            {(pipelines.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        );
      }
      if (lk.module === 'PIPELINE_STAGE') {
        const p = pipelines.data?.find((x) => x.id === pipelineId) ?? pipelines.data?.find((x) => x.isDefault) ?? pipelines.data?.[0];
        return (
          <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
            <option value="">First stage</option>
            {(p?.stages ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.probability}%)</option>)}
          </Select>
        );
      }
      if (lk.module === 'ISSUING_ENTITY') {
        return (
          <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
            <option value="">Choose…</option>
            {(entities.data ?? []).map((en) => <option key={en.id} value={en.id}>{en.code} · {en.gstin} · {en.legalName}</option>)}
          </Select>
        );
      }
      if (lk.module === 'CLOUD_TENANT') {
        const v = values ?? record ?? {};
        return (
          <CloudTenantSelect control={control} disabled={disabled} value={text || null} onChange={(id) => onChange(id)}
            accountId={(v.accountId as string | null) ?? null} endCustomerId={(v.endCustomerId as string | null) ?? null} />
        );
      }
      if (lk.module === 'WAREHOUSE') {
        return (
          <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
            <option value="">Default warehouse</option>
            {(warehouses.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}{w.code ? ` (${w.code})` : ''}</option>)}
          </Select>
        );
      }
      if (lk.module === 'TERRITORY') {
        return <Input {...control} disabled value={lookupText(record?.[lk.relation]) || '—'} readOnly />;
      }
      return (
        <LookupInput
          id={control.id}
          target={lk.module}
          path={lk.path}
          value={text || null}
          text={lookupText(record?.[lk.relation])}
          disabled={disabled}
          invalid={control['aria-invalid']}
          describedBy={control['aria-describedby']}
          onChange={(id, o) => { onChange(id); onLookupPicked?.(field, o?.row); }}
        />
      );
    }
    default:
      return <Input {...control} disabled={disabled} maxLength={field.maxLength} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
  }
}
