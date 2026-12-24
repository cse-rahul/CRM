import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Copy, FileText, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, CardHeader, Checkbox, Dialog, EmptyState, ErrorAlert, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { useToast } from '@/components/Toast';
import { PRINT_PATHS, usePrintTemplates, type PrintModule, type PrintTemplate, type TemplateConfig } from '@/components/records/PrintTemplates';
import { api, ApiError } from '@/lib/api';

const MODULES: { value: PrintModule; label: string }[] = [
  { value: 'QUOTE', label: 'Quotes' }, { value: 'SALES_ORDER', label: 'Sales orders' }, { value: 'INVOICE', label: 'Proforma invoices' },
];
const isModule = (v: string | null): v is PrintModule => MODULES.some((m) => m.value === v);
interface Catalog { columns: { key: string; label: string }[]; sections: { key: string; label: string }[] }
interface MergeGroup { group: string; fields: { key: string; label: string }[] }

/** Settings → Print templates: each module's designs, one of them the default. */
export function PrintTemplatesPage() {
  const [params, setParams] = useSearchParams();
  const module: PrintModule = isModule(params.get('module')) ? params.get('module') as PrintModule : 'QUOTE';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = usePrintTemplates(module);
  const [deleting, setDeleting] = useState<PrintTemplate | null>(null);
  const changed = () => queryClient.invalidateQueries({ queryKey: ['print-templates', module] });
  const makeDefault = useMutation({
    mutationFn: (t: PrintTemplate) => api(`/admin/print-templates/${t.id}`, { method: 'PATCH', body: { isDefault: true } }),
    onSuccess: async () => { await changed(); toast('Default template changed'); },
  });
  const duplicate = useMutation({
    mutationFn: (t: PrintTemplate) => api<PrintTemplate>('/admin/print-templates', { method: 'POST', body: { module, name: `${t.name} (copy)`.slice(0, 80), config: t.config } }),
    onSuccess: async (t) => { await changed(); navigate(`/settings/print-templates/${t.id}`); },
  });
  const remove = useMutation({
    mutationFn: (t: PrintTemplate) => api(`/admin/print-templates/${t.id}`, { method: 'DELETE' }),
    onSuccess: async () => { setDeleting(null); await changed(); },
  });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Print templates"
        description="How quotes, sales orders and proforma invoices look as PDF: logo, colours, sections, columns and your own text with merge fields. Make several and pick one when printing or emailing."
        actions={<Button onClick={() => navigate(`/settings/print-templates/new?module=${module}`)}><Plus className="size-4" aria-hidden /> New template</Button>}
      />
      <div className="mb-4 w-56">
        <Select aria-label="Module" value={module} onChange={(e) => setParams({ module: e.target.value })}>
          {MODULES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </Select>
      </div>
      <ErrorAlert error={list.error ?? makeDefault.error ?? duplicate.error} className="mb-4" />
      <Card className="overflow-hidden">
        {list.isPending ? <div className="p-8 text-center"><Spinner /></div> : !list.data?.items.length ? (
          <EmptyState icon={<FileText className="size-8" />} title="No templates yet"
            action={<Button size="sm" onClick={() => navigate(`/settings/print-templates/new?module=${module}`)}><Plus className="size-4" /> New template</Button>}>
            Documents print with the standard layout until you make a template.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.items.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="size-4 shrink-0 rounded-full ring-1 ring-black/10" style={{ background: t.config.accentColor }} aria-hidden />
                  <Link to={`/settings/print-templates/${t.id}`} className="truncate text-sm font-medium text-slate-900 hover:text-brand-700">{t.name}</Link>
                  {t.isDefault && <Badge tone="green">Default</Badge>}
                  <span className="text-xs text-slate-500">{t.config.title}</span>
                </div>
                <div className="flex items-center gap-1">
                  {!t.isDefault && <Button variant="ghost" size="sm" loading={makeDefault.isPending && makeDefault.variables?.id === t.id} onClick={() => makeDefault.mutate(t)}><Star className="size-4" /> Make default</Button>}
                  <Button variant="ghost" size="icon" aria-label={`Edit ${t.name}`} onClick={() => navigate(`/settings/print-templates/${t.id}`)}><Pencil className="size-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Copy ${t.name}`} onClick={() => duplicate.mutate(t)}><Copy className="size-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Delete ${t.name}`} onClick={() => { remove.reset(); setDeleting(t); }}><Trash2 className="size-4" /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={!!deleting} onClose={() => setDeleting(null)} title="Delete template?"
        footer={<><Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting)}>Delete</Button></>}>
        <div className="space-y-3 px-5 py-4 text-sm text-slate-600">
          <p>{deleting?.name} will no longer be offered. Quote versions already saved keep their PDF.</p>
          <ErrorAlert error={remove.error} />
        </div>
      </Dialog>
    </div>
  );
}

/** A text box for template text, with a picker that puts a merge field where the cursor is. */
function MergeText({ label, hint, value, onChange, groups, rows = 3, single }: {
  label: string; hint?: ReactNode; value: string; onChange: (v: string) => void; groups: MergeGroup[]; rows?: number; single?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const insert = (key: string) => {
    if (!key) return;
    const el = ref.current;
    const token = `{{${key}}}`;
    const at = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? at;
    onChange(value.slice(0, at) + token + value.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length); });
  };
  return (
    <Field label={label} hint={hint}>
      {(p) => (
        <div className="space-y-1.5">
          {single
            ? <Input {...p} ref={ref} value={value} onChange={(e) => onChange(e.target.value)} />
            : <Textarea {...p} ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono text-xs" />}
          <Select aria-label={`Insert a merge field into ${label}`} value="" onChange={(e) => insert(e.target.value)} className="h-8 text-xs">
            <option value="">+ Insert merge field…</option>
            {groups.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </optgroup>
            ))}
          </Select>
        </div>
      )}
    </Field>
  );
}

/** The column list: which line item columns print, in what order, under what heading. */
export function ColumnsEditor({ catalog, value, onChange }: { catalog: Catalog['columns']; value: TemplateConfig['columns']; onChange: (v: TemplateConfig['columns']) => void }) {
  const unused = catalog.filter((c) => !value.some((v) => v.key === c.key));
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="space-y-1.5">
      {value.map((c, i) => (
        <div key={c.key} className="flex items-center gap-2">
          <Checkbox label="" aria-label={`Show ${catalog.find((x) => x.key === c.key)?.label ?? c.key}`} checked disabled={c.key === 'description'}
            onChange={() => onChange(value.filter((v) => v.key !== c.key))} />
          <span className="w-24 shrink-0 text-xs text-slate-500">{catalog.find((x) => x.key === c.key)?.label}</span>
          <Input aria-label={`Heading for ${c.key}`} value={c.label} maxLength={30} className="h-8"
            onChange={(e) => onChange(value.map((v) => (v.key === c.key ? { ...v, label: e.target.value } : v)))} />
          <Button variant="ghost" size="icon" aria-label={`Move ${c.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button>
          <Button variant="ghost" size="icon" aria-label={`Move ${c.label} down`} disabled={i === value.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button>
        </div>
      ))}
      {unused.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2">
          {unused.map((c) => <Checkbox key={c.key} label={c.label} checked={false} onChange={() => onChange([...value, { key: c.key, label: c.label }])} />)}
        </div>
      )}
    </div>
  );
}

/** Edit one template, with a live preview of the PDF on your latest record. */
export function PrintTemplateEditorPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const isNew = id === 'new';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const existing = useQuery({ queryKey: ['print-template', id], enabled: !isNew, queryFn: ({ signal }) => api<PrintTemplate>(`/admin/print-templates/${id}`, { signal }) });
  const module: PrintModule | null = isNew ? (isModule(params.get('module')) ? params.get('module') as PrintModule : 'QUOTE') : existing.data?.module ?? null;
  const list = usePrintTemplates(module);
  const catalog = useQuery({ queryKey: ['print-catalog'], queryFn: ({ signal }) => api<Catalog>('/print-templates/catalog', { signal }), staleTime: Infinity });
  const merge = useQuery({ queryKey: ['merge-fields', module], enabled: !!module, queryFn: ({ signal }) => api<MergeGroup[]>(`/print-templates/merge-fields?module=${module}`, { signal }) });

  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [config, setConfig] = useState<TemplateConfig | null>(null);
  useEffect(() => {
    if (config) return;
    if (!isNew && existing.data) { setName(existing.data.name); setIsDefault(existing.data.isDefault); setConfig(existing.data.config); }
    if (isNew && list.data) { setName(''); setIsDefault(!list.data.items.length); setConfig(list.data.standard); }
  }, [isNew, existing.data, list.data, config]);
  const set = <K extends keyof TemplateConfig>(k: K, v: TemplateConfig[K]) => setConfig((c) => (c ? { ...c, [k]: v } : c));

  // The preview follows the design, a moment after the last change.
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  useEffect(() => {
    if (!config || !module) return;
    const timer = setTimeout(() => {
      api<Blob>('/admin/print-templates/preview', { method: 'POST', body: { module, config }, blob: true })
        .then((b) => { setPreviewError(null); setPreview((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(b); }); })
        .catch(setPreviewError);
    }, 700);
    return () => clearTimeout(timer);
  }, [config, module]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<PrintTemplate>('/admin/print-templates', { method: 'POST', body: { module, name: name.trim(), isDefault, config } })
      : api<PrintTemplate>(`/admin/print-templates/${id}`, { method: 'PATCH', body: { name: name.trim(), isDefault, config } })),
    onSuccess: async (t) => {
      await queryClient.invalidateQueries({ queryKey: ['print-templates', t.module] });
      queryClient.setQueryData(['print-template', t.id], t);
      toast('Template saved');
      if (isNew) navigate(`/settings/print-templates/${t.id}`, { replace: true });
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  if (existing.error) return <div className="p-6"><ErrorAlert error={existing.error} /></div>;
  if (!config || !module || !catalog.data) return <div className="p-8 text-center"><Spinner /></div>;
  const groups = merge.data ?? [];
  const label = MODULES.find((m) => m.value === module)?.label ?? module;

  return (
    <div className="mx-auto max-w-[1400px]">
      <Link to={`/settings/print-templates?module=${module}`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-700"><ArrowLeft className="size-4" /> Print templates</Link>
      <PageHeader
        title={isNew ? `New ${label.toLowerCase().replace(/s$/, '')} template` : name || 'Template'}
        description={`Merge fields such as {{Account.name}} are filled from the record when it prints. A line whose fields are all empty is left out. Preview uses your latest ${label.toLowerCase().replace(/s$/, '')}.`}
        actions={<Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Save template</Button>}
      />
      <ErrorAlert error={save.error && !Object.keys(fe).length ? save.error : null} className="mb-4" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-4">
          <Card>
            <CardHeader title="Template" />
            <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
              <Field label="Name" required error={fe.name}>{(p) => <Input {...p} value={name} maxLength={80} placeholder="e.g. Software quote" onChange={(e) => setName(e.target.value)} />}</Field>
              <div className="flex items-end pb-2"><Checkbox label={`Default for ${label.toLowerCase()}`} checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="Look" />
            <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
              <MergeText single label="Title" value={config.title} onChange={(v) => set('title', v)} groups={groups} />
              <Field label="Accent colour" error={fe['config.accentColor']}>
                {(p) => (
                  <div className="flex items-center gap-2">
                    <input type="color" aria-label="Pick the accent colour" value={config.accentColor} onChange={(e) => set('accentColor', e.target.value)} className="h-9 w-12 cursor-pointer rounded border border-slate-300" />
                    <Input {...p} value={config.accentColor} maxLength={7} onChange={(e) => set('accentColor', e.target.value)} />
                  </div>
                )}
              </Field>
              <Field label="Font">
                {(p) => (
                  <Select {...p} value={config.font} onChange={(e) => set('font', e.target.value as TemplateConfig['font'])}>
                    <option value="Helvetica">Helvetica (clean)</option>
                    <option value="Times-Roman">Times (classic)</option>
                    <option value="Courier">Courier (typewriter)</option>
                  </Select>
                )}
              </Field>
              <Field label="Text size">
                {(p) => (
                  <Select {...p} value={String(config.fontSize)} onChange={(e) => set('fontSize', Number(e.target.value))}>
                    {[8, 9, 10, 11].map((n) => <option key={n} value={n}>{n} pt{n === 9 ? ' (standard)' : ''}</option>)}
                  </Select>
                )}
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title="Sections" description="What prints on the page." />
            <div className="grid gap-1.5 px-5 pb-5 sm:grid-cols-2">
              {catalog.data.sections.map((s) => (
                <Checkbox key={s.key} label={s.label} checked={config.sections[s.key] !== false} onChange={(e) => set('sections', { ...config.sections, [s.key]: e.target.checked })} />
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Line item columns" description="Untick to hide, rename the heading, move up or down. Description always prints." />
            <div className="px-5 pb-5">
              <ColumnsEditor catalog={catalog.data.columns} value={config.columns} onChange={(v) => set('columns', v)} />
              {fe['config.columns'] && <p className="mt-1 text-xs text-red-600">{fe['config.columns']}</p>}
            </div>
          </Card>
          <Card>
            <CardHeader title="Text" />
            <div className="space-y-3 px-5 pb-5">
              <MergeText label="Under the title" hint="One line each: number, dates, references." rows={4} value={config.headerLines} onChange={(v) => set('headerLines', v)} groups={groups} />
              <MergeText label="Under your company name" hint="A tagline, phone, email or website." value={config.headerText} onChange={(v) => set('headerText', v)} groups={groups} />
              <MergeText label="Before the line items" hint="e.g. Dear {{Contact.firstName}}, thank you for your enquiry." rows={4} value={config.introText} onChange={(v) => set('introText', v)} groups={groups} />
              <MergeText label="After the totals" hint="e.g. bank details, payment instructions, your contact." rows={4} value={config.closingText} onChange={(v) => set('closingText', v)} groups={groups} />
              <MergeText single label="Signature" value={config.signatureText} onChange={(v) => set('signatureText', v)} groups={groups} />
              <MergeText single label="Page footer" value={config.footerText} onChange={(v) => set('footerText', v)} groups={groups} />
            </div>
          </Card>
        </div>
        <Card className="overflow-hidden lg:sticky lg:top-4 lg:self-start">
          <CardHeader title="Preview" description="Refreshes as you change the design." />
          {previewError ? <div className="px-5 pb-5"><ErrorAlert error={previewError} /></div>
            : preview ? <iframe title="PDF preview" src={preview} className="h-[80vh] w-full border-t border-slate-200" />
              : <div className="p-8 text-center"><Spinner /></div>}
        </Card>
      </div>
      <p className="mt-3 text-xs text-slate-500">Prints from {PRINT_PATHS[module]} with the PDF button, and goes with emails.</p>
    </div>
  );
}
