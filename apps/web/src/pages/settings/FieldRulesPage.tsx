import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, ErrorAlert, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useModuleMeta, useModules } from '@/lib/meta';
import type { FieldRule, ModuleMeta } from '@/lib/types';

type Operator = FieldRule['operator'];
const OPERATORS: { value: Operator; label: string }[] = [
  { value: 'IN', label: 'is any of' },
  { value: 'NOT_IN', label: 'is none of' },
  { value: 'EMPTY', label: 'is empty' },
  { value: 'NOT_EMPTY', label: 'is not empty' },
];
const needsValues = (op: Operator) => op === 'IN' || op === 'NOT_IN';

interface FieldChoice { name: string; label: string; options?: string[]; writable: boolean }

/** Standard and custom fields of a module, by the names rules use (custom ones as customFields.<apiName>). */
export function ruleFieldChoices(meta: ModuleMeta): FieldChoice[] {
  return [
    ...meta.fields.map((f) => ({
      name: f.name, label: f.label, writable: !f.readOnly,
      options: f.type === 'boolean' ? ['true', 'false'] : f.options,
    })),
    ...meta.customFields.map((c) => ({
      name: `customFields.${c.apiName}`, label: c.label, writable: !c.readOnly && c.type !== 'FORMULA',
      options: c.type === 'BOOLEAN' ? ['true', 'false'] : c.options?.values,
    })),
  ];
}

function Checklist({ label, hint, choices, value, onChange, error }: {
  label: string; hint?: string; choices: { name: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; error?: string;
}) {
  const toggle = (name: string, on: boolean) => onChange(on ? [...value, name] : value.filter((v) => v !== name));
  return (
    <fieldset>
      <legend className="text-sm font-medium text-slate-800">{label}</legend>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
      <div className="mt-1.5 grid grid-cols-1 max-h-40 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">
        {choices.map((c) => <Checkbox key={c.name} label={c.label} checked={value.includes(c.name)} onChange={(e) => toggle(c.name, e.target.checked)} />)}
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </fieldset>
  );
}

function RuleDialog({ meta, rule, onClose }: { meta: ModuleMeta; rule: FieldRule | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const choices = ruleFieldChoices(meta);
  const [name, setName] = useState(rule?.name ?? '');
  const [conditionField, setConditionField] = useState(rule?.conditionField ?? choices.find((c) => c.options?.length)?.name ?? choices[0]?.name ?? '');
  const [operator, setOperator] = useState<Operator>(rule?.operator ?? 'IN');
  const [values, setValues] = useState<string[]>(rule?.values ?? []);
  const [freeValues, setFreeValues] = useState((rule?.values ?? []).join(', '));
  const [requiredFields, setRequired] = useState<string[]>(rule?.requiredFields ?? []);
  const [showFields, setShow] = useState<string[]>(rule?.showFields ?? []);
  const [hideFields, setHide] = useState<string[]>(rule?.hideFields ?? []);
  const [askInPopup, setAsk] = useState(rule?.askInPopup ?? true);
  const [isActive, setActive] = useState(rule?.isActive ?? true);

  const watched = choices.find((c) => c.name === conditionField);
  const others = choices.filter((c) => c.name !== conditionField);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), conditionField, operator, isActive, askInPopup, requiredFields, showFields, hideFields,
        values: !needsValues(operator) ? [] : watched?.options?.length ? values : freeValues.split(',').map((v) => v.trim()).filter(Boolean),
      };
      return rule
        ? api<FieldRule>(`/admin/field-rules/${rule.id}`, { method: 'PATCH', body })
        : api<FieldRule>('/admin/field-rules', { method: 'POST', body: { ...body, module: meta.module } });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-field-rules'] }),
        queryClient.invalidateQueries({ queryKey: ['meta', 'module', meta.module] }),
      ]);
      onClose();
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };

  return (
    <Dialog open onClose={onClose} title={rule ? 'Edit field rule' : 'New field rule'}
      description={`When a ${meta.label.toLowerCase()} field has certain values, make other fields mandatory, or show or hide them.`}>
      <form onSubmit={submit} className="space-y-4 px-5 py-4" noValidate>
        <Field label="Rule name" required error={fe.name}>
          {(p) => <Input {...p} autoFocus maxLength={100} placeholder="e.g. Lost reason for lost leads" value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="When field" error={fe.conditionField}>
            {(p) => (
              <Select {...p} value={conditionField} onChange={(e) => {
                setConditionField(e.target.value); setValues([]); setFreeValues('');
                setRequired((s) => s.filter((f) => f !== e.target.value)); setShow((s) => s.filter((f) => f !== e.target.value)); setHide((s) => s.filter((f) => f !== e.target.value));
              }}>
                {choices.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Condition">
            {(p) => (
              <Select {...p} value={operator} onChange={(e) => setOperator(e.target.value as Operator)}>
                {OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            )}
          </Field>
        </div>
        {needsValues(operator) && (watched?.options?.length ? (
          <Checklist label="Values" choices={watched.options.map((o) => ({ name: o, label: o }))} value={values} onChange={setValues} error={fe.values} />
        ) : (
          <Field label="Values" hint="Separate values with commas." required error={fe.values}>
            {(p) => <Input {...p} value={freeValues} onChange={(e) => setFreeValues(e.target.value)} />}
          </Field>
        ))}

        <Checklist label="Make mandatory" hint="Shown and required while the condition is true."
          choices={others.filter((c) => c.writable)} value={requiredFields} onChange={setRequired} error={fe.requiredFields} />
        <Checklist label="Show fields" hint="Hidden on the form until the condition is true."
          choices={others} value={showFields} onChange={setShow} error={fe.showFields} />
        <Checklist label="Hide fields" hint="Hidden while the condition is true."
          choices={others.filter((c) => !requiredFields.includes(c.name))} value={hideFields} onChange={setHide} error={fe.hideFields} />

        <div className="space-y-2">
          <Checkbox label="Ask for mandatory fields in a popup when the condition becomes true" checked={askInPopup} onChange={(e) => setAsk(e.target.checked)} />
          <Checkbox label="Active" checked={isActive} onChange={(e) => setActive(e.target.checked)} />
        </div>
        <ErrorAlert error={save.error} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{rule ? 'Save rule' : 'Create rule'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** "Lead status is any of Lost Lead, Junk Lead" */
export function describeCondition(rule: FieldRule, labels: Map<string, string>): string {
  const op = OPERATORS.find((o) => o.value === rule.operator)?.label ?? rule.operator;
  return `${labels.get(rule.conditionField) ?? rule.conditionField} ${op}${needsValues(rule.operator) ? ` ${rule.values.join(', ')}` : ''}`;
}

export function FieldRulesPage() {
  const modules = useModules();
  const [module, setModule] = useState('LEAD');
  const meta = useModuleMeta(module);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<FieldRule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<FieldRule | null>(null);

  const list = useQuery({
    queryKey: ['admin-field-rules', module],
    queryFn: ({ signal }) => api<FieldRule[]>('/admin/field-rules', { query: { module }, signal }),
  });
  const changed = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['admin-field-rules'] }),
    queryClient.invalidateQueries({ queryKey: ['meta', 'module', module] }),
  ]);
  const toggle = useMutation({
    mutationFn: (r: FieldRule) => api(`/admin/field-rules/${r.id}`, { method: 'PATCH', body: { isActive: !r.isActive } }),
    onSuccess: changed,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/field-rules/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { setDeleting(null); await changed(); },
  });

  const labels = new Map(meta.data ? ruleFieldChoices(meta.data).map((c) => [c.name, c.label]) : []);
  const names = (list: string[]) => list.map((f) => labels.get(f) ?? f).join(', ');

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Field rules"
        description="Make fields mandatory, or show and hide them, based on another field's value. Rules apply on forms, in the status popup and on the API."
        actions={<Button disabled={!meta.data} onClick={() => setEditing('new')}><Plus className="size-4" aria-hidden /> New rule</Button>}
      />
      <div className="mb-4 w-48">
        <Select aria-label="Module" value={module} onChange={(e) => setModule(e.target.value)}>
          {(modules.data ?? []).map((m) => <option key={m.module} value={m.module}>{m.plural}</option>)}
        </Select>
      </div>

      <ErrorAlert error={list.error ?? toggle.error} className="mb-4" />
      <Card className="overflow-hidden">
        {list.isPending ? <div className="p-8 text-center"><Spinner /></div> : !list.data?.length ? (
          <EmptyState icon={<ListChecks className="size-8" />} title="No field rules yet">
            For example: when Lead status is Lost Lead, make Lost reason mandatory and ask for it in a popup.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0 space-y-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                    {r.name}
                    {!r.isActive && <Badge>Inactive</Badge>}
                    {r.askInPopup && !!r.requiredFields.length && <Badge tone="brand">Popup</Badge>}
                  </p>
                  <p className="text-slate-600">When {describeCondition(r, labels)}</p>
                  <div className="space-y-0.5 text-xs text-slate-500">
                    {!!r.requiredFields.length && <p><span className="font-medium text-amber-700">Mandatory:</span> {names(r.requiredFields)}</p>}
                    {!!r.showFields.length && <p><span className="font-medium text-slate-700">Show:</span> {names(r.showFields)}</p>}
                    {!!r.hideFields.length && <p><span className="font-medium text-slate-700">Hide:</span> {names(r.hideFields)}</p>}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="sm" loading={toggle.isPending && toggle.variables?.id === r.id} onClick={() => toggle.mutate(r)}>
                    {r.isActive ? 'Deactivate' : 'Activate'}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={!meta.data} onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => { remove.reset(); setDeleting(r); }} aria-label={`Delete ${r.name}`}><Trash2 className="size-4" aria-hidden /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {editing && meta.data && <RuleDialog key={editing === 'new' ? 'new' : editing.id} meta={meta.data} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      <Dialog open={!!deleting} onClose={() => setDeleting(null)} title="Delete field rule?">
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600"><strong>{deleting?.name}</strong> will stop applying. Values already saved are kept.</p>
          <ErrorAlert error={remove.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="destructive" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.id)}>Delete</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
