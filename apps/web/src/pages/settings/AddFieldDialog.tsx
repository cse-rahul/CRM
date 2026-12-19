import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button, Checkbox, Dialog, ErrorAlert, Field, Input, Select, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useModules } from '@/lib/meta';
import type { CustomFieldDefinition, CustomFieldType } from '@/lib/types';
import { toApiName } from '@/lib/utils';


export const TYPE_LABELS: Record<CustomFieldType, string> = {
  TEXT: 'Text', TEXTAREA: 'Long text', NUMBER: 'Whole number', DECIMAL: 'Decimal', CURRENCY: 'Amount (₹)',
  DATE: 'Date', DATETIME: 'Date & time', BOOLEAN: 'Yes / No', PICKLIST: 'Picklist', MULTI_PICKLIST: 'Multi-select picklist',
  EMAIL: 'Email', PHONE: 'Phone', URL: 'Web address', LOOKUP: 'Lookup', FORMULA: 'Formula',
};
const UNIQUE_TYPES: CustomFieldType[] = ['TEXT', 'EMAIL', 'PHONE', 'NUMBER', 'URL'];

export function AddFieldDialog({ module, open, onClose, initialType = 'TEXT', onCreated }: {
  module: string; open: boolean; onClose: () => void;
  /** The type picked before opening (e.g. dragged from the Layouts palette). */
  initialType?: CustomFieldType;
  onCreated?: (field: CustomFieldDefinition) => void;
}) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState('');
  const [apiName, setApiName] = useState('');
  const [apiNameTouched, setApiNameTouched] = useState(false);
  const [type, setType] = useState<CustomFieldType>(initialType);
  const [required, setRequired] = useState(false);
  const [unique, setUnique] = useState(false);
  const [values, setValues] = useState('');
  const [scale, setScale] = useState('2');
  const [maxLength, setMaxLength] = useState('');
  const [expression, setExpression] = useState('');
  const [target, setTarget] = useState('ACCOUNT');
  const lookupModules = useModules();

  const reset = () => {
    setLabel(''); setApiName(''); setApiNameTouched(false); setType('TEXT'); setRequired(false); setUnique(false);
    setValues(''); setScale('2'); setMaxLength(''); setExpression('');
  };

  const create = useMutation({
    mutationFn: () => {
      const options: Record<string, unknown> = {};
      if (type === 'PICKLIST' || type === 'MULTI_PICKLIST') options.values = values.split('\n').map((v) => v.trim()).filter(Boolean);
      if (type === 'DECIMAL' || type === 'FORMULA') options.scale = Number(scale);
      if (type === 'TEXT' && maxLength) options.maxLength = Number(maxLength);
      if (type === 'LOOKUP') options.targetModule = target;
      if (type === 'FORMULA') options.expression = expression;
      return api<CustomFieldDefinition>('/admin/custom-fields', {
        method: 'POST',
        body: { module, label: label.trim(), apiName, type, required: type !== 'FORMULA' && required, unique: UNIQUE_TYPES.includes(type) && unique, options },
      });
    },
    onSuccess: async (created) => {
      onCreated?.(created);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-custom-fields'] }),
        queryClient.invalidateQueries({ queryKey: ['custom-fields'] }),
      ]);
      reset();
      onClose();
    },
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Dialog open={open} onClose={onClose} title="Add custom field">
      <form onSubmit={submit} className="space-y-4 px-5 py-4" noValidate>
        <Field label="Label" required error={fe.label}>
          {(p) => (
            <Input {...p} autoFocus maxLength={100} value={label} onChange={(e) => {
              setLabel(e.target.value);
              if (!apiNameTouched) setApiName(toApiName(e.target.value));
            }} />
          )}
        </Field>
        <Field label="API name" required error={fe.apiName} hint="Used by integrations and formulas. Cannot be changed later.">
          {(p) => (
            <Input {...p} className="font-mono" maxLength={40} value={apiName} onChange={(e) => { setApiNameTouched(true); setApiName(e.target.value); }} />
          )}
        </Field>
        <Field label="Type" hint="Cannot be changed later.">
          {(p) => (
            <Select {...p} value={type} onChange={(e) => setType(e.target.value as CustomFieldType)}>
              {Object.entries(TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          )}
        </Field>

        {(type === 'PICKLIST' || type === 'MULTI_PICKLIST') && (
          <Field label="Values" hint="One per line." required>
            {(p) => <Textarea {...p} rows={5} value={values} onChange={(e) => setValues(e.target.value)} />}
          </Field>
        )}
        {type === 'TEXT' && (
          <Field label="Maximum length" hint="1–255; leave empty for 255.">
            {(p) => <Input {...p} inputMode="numeric" value={maxLength} onChange={(e) => setMaxLength(e.target.value.replace(/\D/g, ''))} />}
          </Field>
        )}
        {(type === 'DECIMAL' || type === 'FORMULA') && (
          <Field label="Decimal places">
            {(p) => (
              <Select {...p} value={scale} onChange={(e) => setScale(e.target.value)}>
                {[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            )}
          </Field>
        )}
        {type === 'FORMULA' && (
          <Field label="Expression" required hint="Use other numeric fields by API name, e.g. monthly_value * 12. Supports + − × ÷ and ROUND(), ABS(), MIN(), MAX().">
            {(p) => <Input {...p} className="font-mono" value={expression} onChange={(e) => setExpression(e.target.value)} />}
          </Field>
        )}
        {type === 'LOOKUP' && (
          <Field label="Links to">
            {(p) => (
              <Select {...p} value={target} onChange={(e) => setTarget(e.target.value)}>
                {(lookupModules.data ?? []).map((m) => <option key={m.module} value={m.module}>{m.label}</option>)}
                <option value="USER">User</option>
              </Select>
            )}
          </Field>
        )}

        {type !== 'FORMULA' && (
          <div className="flex gap-6">
            <Checkbox label="Required" checked={required} onChange={(e) => setRequired(e.target.checked)} />
            {UNIQUE_TYPES.includes(type) && <Checkbox label="Unique" checked={unique} onChange={(e) => setUnique(e.target.checked)} />}
          </div>
        )}

        <ErrorAlert error={create.error} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending} disabled={!label.trim() || !apiName}>Add field</Button>
        </div>
      </form>
    </Dialog>
  );
}
