import { Checkbox, Input, Select, Textarea } from '@/components/ui';
import { formatCalendarDate, formatDateTime, inr } from '@/lib/format';
import type { CustomField } from '@/lib/types';

type ControlProps = { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };

/** Datetime values are ISO UTC; <input type="datetime-local"> wants local 'YYYY-MM-DDTHH:mm'. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Form value for a custom field. Empty input becomes null (clears the value); numbers and amounts stay
 * strings so the server parses them exactly.
 */
export function CustomFieldInput({
  field, value, onChange, control,
}: {
  field: CustomField;
  value: unknown;
  onChange: (value: unknown) => void;
  control: ControlProps;
}) {
  const disabled = field.readOnly;
  const text = value === null || value === undefined ? '' : String(value);
  const orNull = (s: string) => (s === '' ? null : s);

  switch (field.type) {
    case 'TEXTAREA':
      return <Textarea {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'NUMBER':
      return <Input {...control} disabled={disabled} inputMode="numeric" value={text} onChange={(e) => onChange(orNull(e.target.value.trim()))} />;
    case 'DECIMAL':
    case 'CURRENCY':
    case 'FORMULA':
      return (
        <Input
          {...control}
          disabled={disabled}
          inputMode="decimal"
          placeholder={field.type === 'CURRENCY' ? '0.00' : undefined}
          value={text}
          onChange={(e) => onChange(orNull(e.target.value.trim()))}
        />
      );
    case 'DATE':
      return <Input {...control} type="date" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))} />;
    case 'DATETIME':
      return (
        <Input
          {...control}
          type="datetime-local"
          disabled={disabled}
          value={text ? toLocalInput(text) : ''}
          onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)}
        />
      );
    case 'BOOLEAN':
      return (
        <div className="pt-1">
          <Checkbox id={control.id} label="Yes" disabled={disabled} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        </div>
      );
    case 'PICKLIST':
      return (
        <Select {...control} disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value))}>
          <option value="">—</option>
          {(field.options?.values ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
          {/* A value since removed from the list stays on the record. */}
          {text && !(field.options?.values ?? []).includes(text) && <option value={text}>{text} (no longer in the list)</option>}
        </Select>
      );
    case 'MULTI_PICKLIST': {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div role="group" aria-labelledby={control.id} className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
          {[...(field.options?.values ?? []), ...selected.filter((v) => !(field.options?.values ?? []).includes(v))].map((v) => (
            <Checkbox
              key={v}
              label={(field.options?.values ?? []).includes(v) ? v : `${v} (no longer in the list)`}
              disabled={disabled}
              checked={selected.includes(v)}
              onChange={(e) => {
                const next = e.target.checked ? [...selected, v] : selected.filter((s) => s !== v);
                onChange(next.length ? next : null);
              }}
            />
          ))}
        </div>
      );
    }
    case 'EMAIL':
      return <Input {...control} type="email" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value.trim()))} />;
    case 'PHONE':
      return <Input {...control} type="tel" disabled={disabled} value={text} onChange={(e) => onChange(orNull(e.target.value.trim()))} />;
    case 'URL':
      return <Input {...control} type="text" inputMode="url" autoComplete="url" disabled={disabled} placeholder="www.example.com" value={text} onChange={(e) => onChange(orNull(e.target.value.trim()))} />;
    case 'LOOKUP':
      return (
        <Input
          {...control}
          disabled={disabled}
          placeholder={`${field.options?.targetModule ?? 'Record'} id`}
          value={text}
          onChange={(e) => onChange(orNull(e.target.value.trim()))}
        />
      );
    default:
      return (
        <Input {...control} disabled={disabled} maxLength={field.options?.maxLength} value={text} onChange={(e) => onChange(orNull(e.target.value))} />
      );
  }
}

/** Read-only display of a stored custom field value. */
export function formatCustomValue(field: Pick<CustomField, 'type'>, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (field.type) {
    case 'BOOLEAN':
      return value ? 'Yes' : 'No';
    case 'CURRENCY':
      return inr(String(value));
    case 'DATE':
      return formatCalendarDate(String(value));
    case 'DATETIME':
      return formatDateTime(String(value));
    case 'MULTI_PICKLIST':
      return Array.isArray(value) ? value.join(', ') : String(value);
    default:
      return String(value);
  }
}
