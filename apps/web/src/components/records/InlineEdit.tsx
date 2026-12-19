import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, X } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { CustomFieldInput } from '@/components/CustomFieldInput';
import { addressToForm, FieldInput, formToAddress, type AddressForm } from '@/components/records/FieldInput';
import { RuleFieldsDialog, type RuleAnswers } from '@/components/records/RuleFieldsDialog';
import { Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { evaluateRules } from '@/lib/rules';
import type { Address, CustomField, FieldMeta, ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

export type Patch = Record<string, unknown> & { customFields?: Record<string, unknown> };
interface SaveOptions { title: string; onSaved?: (saved: RecordRow) => void; onError?: (err: unknown) => void }

const ruleFields = (err: unknown) =>
  err instanceof ApiError && err.code === 'FIELD_RULE' ? ((err.details as { fields?: string[] } | null)?.fields ?? []) : [];

/**
 * PATCH a few fields of a record from its detail page. Field rules apply as on the form: fields a rule makes
 * mandatory are asked for in a popup first, and a FIELD_RULE refusal from the server opens the same popup.
 */
export function useRecordPatch(meta: ModuleMeta, row: RecordRow) {
  const queryClient = useQueryClient();
  const [prompt, setPrompt] = useState<{ patch: Patch; fields: string[]; opts: SaveOptions } | null>(null);
  const mutation = useMutation({
    mutationFn: (patch: Patch) => api<RecordRow>(`/${meta.path}/${row.id}`, { method: 'PATCH', body: patch, headers: { 'If-Match': `"${row.version}"` } }),
  });
  const custom = (row.customFields as Record<string, unknown> | null) ?? {};

  const send = async (patch: Patch, opts: SaveOptions) => {
    try {
      const saved = await mutation.mutateAsync(patch);
      queryClient.setQueryData(['records', meta.module, row.id], saved);
      setPrompt(null);
      opts.onSaved?.(saved);
      await queryClient.invalidateQueries({ queryKey: ['records'] });
    } catch (err) {
      const fields = ruleFields(err);
      if (fields.length) setPrompt({ patch, fields, opts });
      else if (prompt) return; // shown inside the popup
      else opts.onError?.(err);
    }
  };

  const save = (patch: Patch, opts: SaveOptions) => {
    mutation.reset();
    const { customFields, ...values } = patch;
    const missing = evaluateRules(meta, { ...row, ...values }, { ...custom, ...customFields }).missing();
    if (missing.length) setPrompt({ patch, fields: missing, opts });
    else void send(patch, opts);
  };

  const answer = (answers: RuleAnswers) => {
    if (!prompt) return;
    const customFields = { ...prompt.patch.customFields, ...answers.customFields };
    void send({ ...prompt.patch, ...answers.values, ...(Object.keys(customFields).length ? { customFields } : {}) }, prompt.opts);
  };

  const dialog = prompt && (
    <RuleFieldsDialog
      key={prompt.fields.join()}
      meta={meta} record={row} fields={prompt.fields} apiShape
      title={prompt.opts.title}
      description="These fields are required for this change."
      saving={mutation.isPending}
      error={ruleFields(mutation.error).length ? null : mutation.error}
      onCancel={() => { setPrompt(null); mutation.reset(); }}
      onSubmit={answer}
    />
  );

  return { save, pending: mutation.isPending, dialog };
}

/** A label and value on the overview that turns into an input in place, saving just that field. */
export function InlineField({
  label, wide, children, editable, editing, onEditingChange, field, custom, row, onSave, pending,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
  editable: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  field?: FieldMeta;
  custom?: CustomField;
  row: RecordRow;
  onSave: (patch: Patch, done: () => void, fail: (err: unknown) => void) => void;
  pending: boolean;
}) {
  const initial = () => field
    ? (field.type === 'address' ? addressToForm((row[field.name] as Address | null) ?? null) : row[field.name] ?? null)
    : ((row.customFields as Record<string, unknown> | null)?.[custom!.apiName] ?? null);
  const [draft, setDraft] = useState<unknown>(initial);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const control = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `${id}-error` : undefined };

  const start = () => { setDraft(initial()); setError(null); onEditingChange(true); };
  const cancel = () => { setError(null); onEditingChange(false); };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if ((field?.required || custom?.required) && (draft === null || draft === '' || (Array.isArray(draft) && !draft.length))) {
      setError(`${label} is required`);
      return;
    }
    const patch: Patch = field
      ? { [field.name]: field.type === 'address' ? formToAddress(draft as AddressForm) : draft }
      : { customFields: { [custom!.apiName]: draft } };
    onSave(patch, () => onEditingChange(false), (err) => {
      const fe = err instanceof ApiError ? err.fieldErrors() : {};
      const key = field ? field.name : `customFields.${custom!.apiName}`;
      setError(fe[key] ?? (err instanceof Error ? err.message : 'Could not save'));
    });
  };

  return (
    <div className={cn('group border-b border-slate-100 py-2.5', wide && 'sm:col-span-2')}>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      {editing ? (
        <dd className="mt-1">
          <form onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }} className="space-y-2" noValidate>
            <label htmlFor={id} className="sr-only">{label}</label>
            {field
              ? <FieldInput field={field} value={draft} record={row} pipelineId={(row.pipelineId as string | null) ?? null}
                  control={control}
                  onChange={setDraft} />
              : <CustomFieldInput field={custom!} value={draft}
                  control={control}
                  onChange={setDraft} />}
            {error && <p id={`${id}-error`} className="text-xs text-red-600">{error}</p>}
            <div className="flex gap-1.5">
              <Button type="submit" size="sm" loading={pending}><Check className="size-3.5" aria-hidden /> Save</Button>
              <Button type="button" size="sm" variant="outline" onClick={cancel}><X className="size-3.5" aria-hidden /> Cancel</Button>
            </div>
          </form>
        </dd>
      ) : (
        <dd className="mt-0.5 flex items-start gap-2 text-sm text-slate-900">
          <span className="min-w-0 flex-1 break-words whitespace-pre-line">{children || <span className="text-slate-300">—</span>}</span>
          {editable && (
            <button type="button" onClick={start} aria-label={`Edit ${label}`} title={`Edit ${label}`}
              className="-my-1 shrink-0 cursor-pointer rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-brand-700 focus-visible:opacity-100 can-hover:opacity-0 can-hover:group-hover:opacity-100">
              <Pencil className="size-3.5" />
            </button>
          )}
        </dd>
      )}
    </div>
  );
}
