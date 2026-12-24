import { validateGstin } from '@crm/gst';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CustomFieldInput } from '@/components/CustomFieldInput';
import { addressToForm, FieldInput, formToAddress, type AddressForm } from '@/components/records/FieldInput';
import { LinkPicker, ParticipantsEditor, type Participant } from '@/components/records/activities';
import { emptyLine, LineItemsEditor } from '@/components/records/LineItemsEditor';
import { RuleFieldsDialog } from '@/components/records/RuleFieldsDialog';
import { evaluateRules } from '@/lib/rules';
import { Button, Card, CardHeader, EmptyState, ErrorAlert, Field, PageSkeleton } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { useToast } from '@/components/Toast';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { buttonOn, isFieldVisible, recordTitle } from '@/lib/fields';
import { isWebAddress, WEB_ADDRESS_MESSAGE } from '@/lib/web';
import { useModuleByPath, useModuleMeta, useMyEntities } from '@/lib/meta';
import type { Address, DocLine, FieldMeta, ModuleMeta, RecordRow } from '@/lib/types';
import { sectionColumns } from '@/lib/layout';

type Values = Record<string, unknown>;

const GSTIN_ERRORS: Record<string, string> = {
  FORMAT: 'A GSTIN has 15 characters, e.g. 27AAPFU0939F1ZV',
  STATE_CODE: 'The first two digits are not a GST state code',
  CHECKSUM: 'The last character does not match; check for a typo',
};

/** Fields shown on the form: writable ones, minus territory (assigned by rules); computed fields stay on the detail page. */
/** Categories billed as subscriptions (Software licences, AMC): they carry a start and end date. */
const RECURRING = new Set(['Software', 'AMC']);

function formFields(meta: ModuleMeta): FieldMeta[] {
  return meta.fields.filter((f) => !f.readOnly && f.section !== 'System' && f.lookup?.module !== 'TERRITORY');
}

function initialValues(meta: ModuleMeta, record: RecordRow | null, params: URLSearchParams): Values {
  const v: Values = {};
  for (const f of meta.fields) {
    const raw = record ? record[f.name] : params.get(f.name) ?? f.defaultValue ?? null;
    v[f.name] = f.type === 'address' ? addressToForm(raw as Address | null) : raw ?? null;
  }
  return v;
}

/** Where custom fields sit until an admin places them (Settings → Layouts). */
const CUSTOM_SECTION = 'Additional information';

/** Document dates that a copy starts on today. */
const DOC_DATES = ['quoteDate', 'orderDate', 'invoiceDate'];

/**
 * A new record prefilled from another (Clone): every writable field and custom field, with the status back to its
 * default, document dates today, and lines copied as new lines, without their links to orders or subscriptions.
 */
function cloneValues(meta: ModuleMeta, source: RecordRow): Values {
  const v = initialValues(meta, source, new URLSearchParams());
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  for (const f of meta.fields) {
    if (f.name === 'status') v.status = f.defaultValue ?? null;
    if (DOC_DATES.includes(f.name)) v[f.name] = today;
  }
  return v;
}

const cloneLine = (l: DocLine): DocLine => {
  const { id: _id, parentLineId: _p, subscriptionId: _s, subscriptionAction: _a, snapshot: _sn, orderLineId: _o, ...rest } = l;
  return { ...rest, serviceStart: null, serviceEnd: null, termEnd: null, coverageStart: null, coverageEnd: null };
};

/** A new meeting starts at the next full hour and lasts an hour. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MESSAGE = 'Enter an email address like name@company.com';
const LINE_PARTS: Record<string, string> = { description: 'description', quantity: 'quantity', unitPrice: 'price', discountPercent: 'discount', taxRate: 'GST rate', hsnSac: 'HSN/SAC', unit: 'unit', productId: 'product' };

/** "lines.1.quantity" → "Line 2 quantity: …", so a server error names the line and the box to fix. */
function lineError(entry: [string, string] | undefined): string | undefined {
  if (!entry) return undefined;
  const [key, message] = entry;
  const m = /^lines\.(\d+)(?:\.(\w+))?/.exec(key);
  if (!m) return message;
  return `Line ${Number(m[1]) + 1}${m[2] ? ` ${LINE_PARTS[m[2]] ?? m[2]}` : ''}: ${message}`;
}

export function nextHour(now = new Date()): { startsAt: string; endsAt: string } {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3600_000).toISOString() };
}

/** A path inside this app (not another site: no scheme, no protocol-relative //). */
export function safeReturnTo(path: string | null): string | null {
  return path && path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') ? path : null;
}

function newValues(meta: ModuleMeta, params: URLSearchParams): Values {
  const v = initialValues(meta, null, params);
  if (meta.module === 'MEETING' && !v.startsAt) Object.assign(v, nextHour());
  if (meta.module === 'CALL' && !v.startsAt) v.startsAt = nextHour().startsAt;
  if (meta.features.lines) {
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    for (const d of DOC_DATES) if (d in v && !v[d]) v[d] = today;
  }
  return v;
}

const toLineInput = (l: DocLine) => ({
  ...(l.id ? { id: l.id } : {}),
  productId: l.productId ?? null, description: l.description.trim(), hsnSac: l.hsnSac || null, isService: l.isService,
  quantity: l.quantity, unit: l.unit || null, unitPrice: l.unitPrice, discountPercent: l.discountPercent || '0', taxRate: l.taxRate,
  ...(l.billingTerm ? { billingTerm: l.billingTerm } : {}),
  ...(l.parentLineId ? { parentLineId: l.parentLineId } : {}),
  ...(l.serviceStart ? { serviceStart: l.serviceStart } : {}),
  ...(l.termEnd ? { termEnd: l.termEnd } : {}),
  ...(l.subscriptionId ? { subscriptionId: l.subscriptionId, subscriptionAction: l.subscriptionAction } : {}),
  ...(l.snapshot ? { snapshot: l.snapshot } : {}),
  ...(l.orderLineId ? { orderLineId: l.orderLineId } : {}),
  ...(l.coverageType ? { coverageType: l.coverageType, coverageStart: l.coverageStart || null, coverageEnd: l.coverageEnd || null } : {}),
});

/** Request body from form state: writable standard fields, writable custom fields, lines, a meeting's participants. */
function toBody(meta: ModuleMeta, values: Values, custom: Values, lines: DocLine[] | null, participants: Participant[] | null = null) {
  const body: Values = {};
  for (const f of formFields(meta)) {
    if (f.readOnly || !isFieldVisible(f, values, meta.fields)) continue;
    const v = values[f.name];
    body[f.name] = f.type === 'address' ? formToAddress(v as AddressForm) : v ?? null;
  }
  const writableCustom = new Set(meta.customFields.filter((c) => !c.readOnly).map((c) => c.apiName));
  body.customFields = Object.fromEntries(Object.entries(custom).filter(([k]) => writableCustom.has(k)));
  if (lines) body.lines = lines.map(toLineInput);
  if (participants) body.participants = participants.map((p) => ({ kind: p.kind, id: p.id }));
  return body;
}

function diff(next: Values, prev: Values): Values {
  const out: Values = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === 'customFields') {
      const c = diff(v as Values, (prev.customFields ?? {}) as Values);
      if (Object.keys(c).length) out.customFields = c;
    } else if (JSON.stringify(v ?? null) !== JSON.stringify(prev[k] ?? null)) out[k] = v;
  }
  return out;
}

/** The document fields one side (bill to or ship to) takes from a company. */
export function partyFields(kind: 'billTo' | 'shipTo', a: RecordRow, v: Values): Values {
  const billing = (a.billingAddress as Address | null) ?? null;
  const shipping = (a.shippingAddress as Address | null) ?? billing;
  return kind === 'billTo' ? {
    ...('customerGstin' in v ? { customerGstin: (a.gstin as string | null) ?? null } : {}),
    ...('billingStateCode' in v ? { billingStateCode: (a.billingStateCode as string | null) ?? billing?.stateCode ?? null } : {}),
    ...('billingAddress' in v ? { billingAddress: addressToForm(billing) } : {}),
  } : {
    ...('shippingStateCode' in v ? { shippingStateCode: shipping?.stateCode ?? (a.billingStateCode as string | null) ?? null } : {}),
    ...('shippingAddress' in v ? { shippingAddress: addressToForm(shipping) } : {}),
  };
}
export function RecordFormPage() {
  const { modulePath, id } = useParams();
  const summary = useModuleByPath(modulePath);
  const meta = useModuleMeta(summary.data?.module);
  const record = useQuery({
    queryKey: ['records', summary.data?.module, id],
    queryFn: ({ signal }) => api<RecordRow>(`/${modulePath}/${id}`, { signal }),
    enabled: !!id && !!summary.data,
  });
  // /:module/new?clone=<id>: a new record prefilled from that one.
  const [search] = useSearchParams();
  const cloneId = !id ? search.get('clone') : null;
  const source = useQuery({
    queryKey: ['records', summary.data?.module, cloneId],
    queryFn: ({ signal }) => api<RecordRow>(`/${modulePath}/${cloneId}`, { signal }),
    enabled: !!cloneId && !!summary.data,
  });
  // /quotes/new?dealId=<id> (a deal's Quotes list): start from the deal, as Settings → Conversion mapping says.
  const draftDealId = !id && !cloneId && summary.data?.module === 'QUOTE' ? search.get('dealId') : null;
  const draft = useQuery({
    queryKey: ['quote-draft', draftDealId],
    queryFn: ({ signal }) => api<RecordRow>(`/deals/${draftDealId}/quote-draft`, { signal }),
    enabled: !!draftDealId, retry: false, staleTime: 0, gcTime: 0,
  });
  if (summary.known && !summary.data) return <NotFoundPage />;
  if (record.error instanceof ApiError && record.error.status === 404) return <NotFoundPage />;
  if (source.error instanceof ApiError && source.error.status === 404) return <NotFoundPage />;
  // A draft that cannot be had (no access to the deal) only means the form starts empty.
  // Settings → Buttons: with New (or Clone) turned off, a record starts only from another one (a deal, a related list).
  if (meta.data && !id) {
    const fromParent = [...search.keys()].some((k) => meta.data!.fields.some((f) => f.name === k && f.type === 'lookup'));
    const blocked = cloneId ? !buttonOn(meta.data, 'clone') : !fromParent && !buttonOn(meta.data, 'new');
    if (blocked) {
      return (
        <div className="p-6">
          <EmptyState title={`${cloneId ? 'Cloning' : 'Creating'} ${meta.data.plural.toLowerCase()} directly is turned off`}>
            {meta.data.module === 'QUOTE' ? 'Start the quote from its deal.' : meta.data.module === 'INVOICE' ? 'Make the proforma invoice from its quote or sales order.' : 'Start it from the record it belongs to.'}
            {' '}Your administrator can turn this back on in Settings → Buttons.
          </EmptyState>
        </div>
      );
    }
  }
  if (!meta.data || (id && !record.data) || (cloneId && !source.data) || (draftDealId && draft.isPending)) {
    const err = meta.error ?? record.error ?? source.error;
    return err ? <div className="p-6"><ErrorAlert error={err} /></div> : <PageSkeleton />;
  }
  return <RecordForm key={`${meta.data.module}:${id ?? cloneId ?? 'new'}:${record.data?.version ?? 0}`} meta={meta.data} record={record.data ?? null} source={source.data ?? null} draft={draft.data ?? null} />;
}

/**
 * A new record's start from another one without copying it whole: standard values for fields of this module, the
 * relations their pickers show, and custom fields. Used for a quote started from a deal.
 */
export function applyDraft(meta: ModuleMeta, values: Values, draft: RecordRow): Values {
  const out = { ...values };
  for (const f of meta.fields) {
    const v = draft[f.name];
    if (v !== undefined && v !== null && v !== '' && !f.readOnly) out[f.name] = v;
  }
  return out;
}

function RecordForm({ meta, record, source, draft = null }: { meta: ModuleMeta; record: RecordRow | null; source: RecordRow | null; draft?: RecordRow | null }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const toast = useToast();
  // ?returnTo=/deals/…: where to go after saving (a page of this app only), e.g. the record an activity was started from.
  const returnTo = safeReturnTo(params.get('returnTo'));
  const isEdit = !!record;
  // A record being created (new or clone) belongs to whoever clicks Create: the owner starts as the signed-in user.
  const { user } = useAuth();
  const me = !record && user && meta.fields.some((f) => f.name === 'ownerId') ? { id: user.id, name: user.name } : null;
  const [values, setValues] = useState<Values>(() => {
    const fresh = draft ? applyDraft(meta, newValues(meta, params), draft) : newValues(meta, params);
    const v = record ? initialValues(meta, record, params) : source ? cloneValues(meta, source) : fresh;
    if (me && (source || !v.ownerId)) v.ownerId = me.id;
    return v;
  });
  const [custom, setCustom] = useState<Values>(() => ({ ...((record ?? source ?? draft)?.customFields ?? {}) }));
  const [lines, setLines] = useState<DocLine[] | null>(() => {
    if (!meta.features.lines) return null;
    if (record) return (record.lines as DocLine[] | undefined) ?? [emptyLine()];
    const copied = (source?.lines as DocLine[] | undefined)?.map(cloneLine);
    return copied?.length ? copied : [emptyLine()];
  });
  const [participants, setParticipants] = useState<Participant[] | null>(() => (meta.module === 'MEETING'
    ? ((record ?? source)?.participants as Participant[] | undefined) ?? [] : null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useRef(false);
  const showErrors = (next: Record<string, string>) => { focusError.current = Object.keys(next).length > 0; setErrors(next); };
  useEffect(() => {
    if (!focusError.current) return;
    focusError.current = false;
    const form = formRef.current;
    const target = form?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form?.querySelector<HTMLElement>('[data-form-error]');
    if (!target) return;
    target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    target.focus?.({ preventScroll: true });
  }, [errors]);
  const clearErrors = (names: string[]) => {
    if (!names.length) return;
    setErrors((e) => {
      const keep = Object.entries(e).filter(([k]) => !names.some((n) => k === n || k.startsWith(`${n}.`)));
      return keep.length === Object.keys(e).length ? e : Object.fromEntries(keep);
    });
  };
  // Display text for prefilled lookups (?accountId=…&accountId__text=…).
  const lookupRecord = useMemo(() => {
    if (record) return record;
    if (source) return me ? { ...source, owner: me } : source;
    const r: Values = me ? { owner: me } : {};
    for (const f of meta.fields) if (f.lookup && params.get(`${f.name}__text`)) r[f.lookup.relation] = { id: params.get(f.name), name: params.get(`${f.name}__text`) };
    for (const f of meta.fields) if (f.lookup && draft?.[f.lookup.relation]) r[f.lookup.relation] = draft[f.lookup.relation];
    return r;
  }, [record, source, draft, meta.fields, params, user]);
  // Lookups the form filled by itself (a contact's account), shown in their pickers.
  const [filledLookups, setFilledLookups] = useState<Values>({});
  const shownLookups = useMemo(() => ({ ...lookupRecord, ...filledLookups }), [lookupRecord, filledLookups]);

  // Tasks, meetings and calls: picking a contact brings its account (in place of one the previous contact brought,
  // never over an account or record picked on purpose); a lead's activity is the lead's alone, so picking a lead
  // clears "Related to" and hides it.
  const whatNames = meta.fields.filter((x) => x.group === 'what').map((x) => x.name);
  const accountOfContact = async (id: unknown) => (typeof id === 'string' && id
    ? ((await api<RecordRow>(`/contacts/${id}`)).account as { id: string; name: string } | null | undefined) ?? null : null);
  const followContact = async (oldId: unknown, newId: string | null) => {
    try {
      const [before, after] = await Promise.all([accountOfContact(oldId), accountOfContact(newId)]);
      setValues((v) => {
        if ((v.contactId ?? null) !== newId || whatNames.some((n) => n !== 'accountId' && v[n])) return v;
        if (v.accountId && v.accountId !== before?.id) return v;
        return { ...v, accountId: after?.id ?? null };
      });
      if (after) setFilledLookups((l) => ({ ...l, account: after }));
    } catch {
      // The account is a convenience: the server links it as well.
    }
  };
  const changeLinks = (group: 'who' | 'what' | undefined, patch: Values) => {
    const next = { ...values, ...patch };
    if (group === 'who' && patch.leadId) for (const n of whatNames) next[n] = null;
    change(next, custom);
    if (group === 'who' && 'contactId' in patch && (patch.contactId ?? null) !== (values.contactId ?? null)) {
      void followContact(values.contactId, (patch.contactId as string | null) ?? null);
    }
  };

  const entities = useMyEntities(!!meta.features.lines);
  const accountId = values.accountId as string | null;
  const account = useQuery({
    queryKey: ['records', 'ACCOUNT', accountId],
    queryFn: ({ signal }) => api<RecordRow>(`/accounts/${accountId}`, { signal }),
    enabled: !!meta.features.lines && !!accountId,
  });
  // Picking an account fills the document's GST details and addresses from it (a new document from an account too).
  const fillFromAccount = useRef(!record && !!accountId);
  useEffect(() => {
    const a = account.data;
    if (!fillFromAccount.current || !a || a.id !== accountId) return;
    fillFromAccount.current = false;
    // Billing or shipping to the end customer keeps that side as it is.
    setValues((v) => ({
      ...v,
      ...(v.billTo === 'End customer' ? {} : partyFields('billTo', a, v)),
      ...(v.shipTo === 'End customer' ? {} : partyFields('shipTo', a, v)),
    }));
  }, [account.data, accountId]);

  /** Bill to or ship to the account or the end customer: copy that company's address (and, billing, its GSTIN and state). */
  const fillParty = async (kind: 'billTo' | 'shipTo', party: unknown, v: Values) => {
    const id = (party === 'End customer' ? v.endCustomerId : v.accountId) as string | null | undefined;
    if (!id) return;
    const a = await queryClient.fetchQuery({ queryKey: ['records', 'ACCOUNT', id], queryFn: ({ signal }) => api<RecordRow>(`/accounts/${id}`, { signal }) });
    setValues((s) => (s[kind] === party ? { ...s, ...partyFields(kind, a, s) } : s));
  };
  useEffect(() => {
    if (!isEdit && meta.features.lines && !values.entityId && entities.data?.length === 1) setValues((v) => ({ ...v, entityId: entities.data![0]!.id }));
  }, [entities.data, isEdit, meta.features.lines, values.entityId]);

  // Field rules (Settings → Field rules): show, hide and make fields mandatory as values change.
  const rules = evaluateRules(meta, values, custom);
  const [prompt, setPrompt] = useState<null | { fields: string[]; names: string[]; undo: { values: Values; custom: Values } }>(null);
  const change = (nextValues: Values, nextCustom: Values) => {
    const before = new Set(rules.matching.map((r) => r.id));
    const after = evaluateRules(meta, nextValues, nextCustom);
    const fresh = after.matching.filter((r) => r.askInPopup && !before.has(r.id));
    const ask = after.missing(fresh);
    if (ask.length) setPrompt({ fields: ask, names: fresh.map((r) => r.name), undo: { values, custom } });
    clearErrors([
      ...Object.keys(nextValues).filter((k) => nextValues[k] !== values[k]),
      ...Object.keys(nextCustom).filter((k) => nextCustom[k] !== custom[k]).map((k) => `customFields.${k}`),
    ]);
    setValues(nextValues);
    setCustom(nextCustom);
  };
  const fields = formFields(meta).filter((f) => isFieldVisible(f, values, meta.fields) && rules.isVisible(f.name));
  const customShown = meta.customFields.filter((c) => rules.isVisible(`customFields.${c.apiName}`));
  const isRequired = (name: string, base: boolean) => base || rules.required.has(name);
  const set = (name: string, v: unknown) => setValues((s) => ({ ...s, [name]: v }));
  /** A Software document takes the publisher of its first licence line's product, until one is chosen. */
  const fillPublisher = (l: { product?: { licencePublisher?: string | null } | null }[]) => {
    const publisher = l.find((x) => x.product?.licencePublisher)?.product?.licencePublisher;
    if (publisher && meta.fields.some((f) => f.name === 'licencePublisher')) {
      setValues((s) => (s.category === 'Software' && !s.licencePublisher ? { ...s, licencePublisher: publisher } : s));
    }
  };
  const hasBothAddresses = fields.some((f) => f.name === 'billingAddress') && fields.some((f) => f.name === 'shippingAddress');
  const copyBillingToShipping = () => setValues((s) => ({
    ...s,
    shippingAddress: { ...(s.billingAddress as AddressForm) },
    ...('shippingStateCode' in s ? { shippingStateCode: s.billingStateCode ?? null } : {}),
  }));

  const onGstin = (f: FieldMeta, v: unknown) => {
    set(f.name, v);
    const r = typeof v === 'string' && v.length === 15 ? validateGstin(v) : null;
    if (r?.valid) {
      setErrors(({ [f.name]: _, ...rest }) => rest);
      setValues((s) => ({
        ...s,
        ...('pan' in s && !s.pan && !meta.fields.find((x) => x.name === 'pan')?.readOnly ? { pan: r.pan } : {}),
        ...('billingStateCode' in s && !s.billingStateCode ? { billingStateCode: r.stateCode } : {}),
      }));
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      const body = toBody(meta, values, custom, lines, participants);
      if (!record) return api<RecordRow>(`/${meta.path}`, { method: 'POST', body });
      const prev = toBody(meta, initialValues(meta, record, new URLSearchParams()), record.customFields ?? {}, (record.lines as DocLine[] | undefined) ?? null,
        participants ? ((record.participants as Participant[] | undefined) ?? []) : null);
      const changes = diff(body, prev);
      if (!Object.keys(changes).length) return record;
      return api<RecordRow>(`/${meta.path}/${record.id}`, { method: 'PATCH', body: changes, headers: { 'If-Match': `"${record.version}"` } });
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(['records', meta.module, saved.id], saved);
      await queryClient.invalidateQueries({ queryKey: ['records'] });
      if (returnTo) {
        toast(`${meta.label} ${record ? 'saved' : 'created'}`);
        navigate(returnTo, { replace: true });
      } else navigate(`/${meta.path}/${saved.id}`, { replace: true });
    },
    onError: (err) => { showErrors(err instanceof ApiError ? err.fieldErrors() : {}); },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const local: Record<string, string> = {};
    for (const f of fields) {
      const v = values[f.name];
      if (isRequired(f.name, f.required) && !f.readOnly && (v === null || v === undefined || v === '')) local[f.name] = `${f.label} is required`;
      if (f.type === 'url' && typeof v === 'string' && v && !isWebAddress(v)) local[f.name] = WEB_ADDRESS_MESSAGE;
      if (f.type === 'email' && typeof v === 'string' && v && !EMAIL.test(v.trim())) local[f.name] = EMAIL_MESSAGE;
      if (f.type === 'gstin' && typeof v === 'string' && v) {
        const r = validateGstin(v);
        if (!r.valid) local[f.name] = GSTIN_ERRORS[r.error] ?? 'Invalid GSTIN';
      }
    }
    for (const c of customShown) {
      const v = custom[c.apiName];
      if (isRequired(`customFields.${c.apiName}`, c.required) && !c.readOnly && (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length))) local[`customFields.${c.apiName}`] = `${c.label} is required`;
      else if (c.type === 'URL' && typeof v === 'string' && v && !isWebAddress(v)) local[`customFields.${c.apiName}`] = WEB_ADDRESS_MESSAGE;
      else if (c.type === 'EMAIL' && typeof v === 'string' && v && !EMAIL.test(v.trim())) local[`customFields.${c.apiName}`] = EMAIL_MESSAGE;
    }
    if (lines) {
      const bad = lines.findIndex((l) => !l.description.trim() || !l.unitPrice || !l.quantity || Number(l.quantity) <= 0);
      if (bad >= 0) local.lines = `Line ${bad + 1}: description, quantity and price are required`;
    }
    showErrors(local);
    if (!Object.keys(local).length) save.mutate();
  };

  const entity = entities.data?.find((e) => e.id === values.entityId);
  const taxInputs = {
    entityStateCode: entity?.stateCode,
    customerKind: account.data?.customerKind as string | undefined,
    customerGstin: (values.customerGstin as string | null) || (account.data?.gstin as string | null),
    billingStateCode: (values.billingStateCode as string | null) || (account.data?.billingStateCode as string | null),
    shippingStateCode: (values.shippingStateCode as string | null) || ((account.data?.shippingAddress as Address | null)?.stateCode ?? null),
  };
  const conflict = save.error instanceof ApiError && save.error.code === 'STALE_VERSION';
  const linesError = errors.lines ?? lineError(Object.entries(errors).find(([k]) => k.startsWith('lines.')));
  const shownErrorKeys = new Set([...fields.map((f) => f.name), ...meta.customFields.map((c) => `customFields.${c.apiName}`)]);
  const shownPrefixes = fields.filter((f) => f.type === 'address').map((f) => `${f.name}.`);
  const otherErrors = Object.entries(errors).filter(([k]) => !shownErrorKeys.has(k) && !k.startsWith('lines') && !shownPrefixes.some((p) => k.startsWith(p)));
  const labelOf = (key: string) => meta.fields.find((x) => x.name === key.split('.')[0])?.label
    ?? meta.customFields.find((c) => `customFields.${c.apiName}` === key)?.label;
  const otherText = otherErrors.map(([k, m]) => {
    const label = labelOf(k);
    return label && !m.toLowerCase().startsWith(label.toLowerCase()) ? `${label}: ${m}` : m;
  });

  // Sections in the organisation's layout order; custom fields sit in theirs (Additional information by default).
  const sections = [...new Set([...meta.sections, ...customShown.map((c) => c.section ?? CUSTOM_SECTION)])].filter((s) => s && s !== 'System' && s !== 'Totals');
  const errorsFor = (name: string) => Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(`${name}.`)).map(([k, v]) => [k.slice(name.length + 1), v]));

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <Link to={isEdit ? `/${meta.path}/${record.id}` : `/${meta.path}`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" aria-hidden /> {isEdit ? recordTitle(meta, record) : meta.plural}
      </Link>
      <h1 className="mb-6 text-xl font-semibold tracking-tight text-slate-900">{isEdit ? `Edit ${meta.label.toLowerCase()}` : source ? `New ${meta.label.toLowerCase()} (copy of ${recordTitle(meta, source)})` : `New ${meta.label.toLowerCase()}`}</h1>

      <form ref={formRef} onSubmit={submit} noValidate className="space-y-5">
        {sections.map((section) => {
          const items = fields.filter((f) => f.section === section);
          const customItems = customShown.filter((c) => (c.section ?? CUSTOM_SECTION) === section);
          const isFirst = section === sections[0];
          if (!items.length && !customItems.length && !(isFirst && lines)) return null;
          return (
            <div key={section} className="space-y-5">
              {!!(items.length || customItems.length) && (
                <Card>
                  <CardHeader title={section} />
                  <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2">
                    {sectionColumns<ReactNode>([
                      ...items.filter((f) => (!f.group || items.find((x) => x.group === f.group) === f) && !(f.group === 'what' && values.leadId)).map((f) => ({ at: f, item: f.group ? (
                      <Field key={`group-${f.group}`} label={f.group === 'who' ? 'Contact or lead' : 'Related to'}
                        hint={f.group === 'who' && values.leadId ? 'A lead’s activity stays with the lead. Converting the lead moves it to the contact, account and deal.' : undefined}
                        error={items.filter((x) => x.group === f.group).map((x) => errors[x.name]).find(Boolean)}>
                        {(p) => (
                          <LinkPicker control={p} fields={items.filter((x) => x.group === f.group)} values={values} record={shownLookups}
                            onChange={(patch) => changeLinks(f.group, patch)} />
                        )}
                      </Field>
                      ) : (
                      <Field
                        key={f.name}
                        label={f.label}
                        required={isRequired(f.name, f.required)}
                        error={errors[f.name]}
                        hint={f.name === 'shippingAddress' && hasBothAddresses ? (
                          <button type="button" onClick={copyBillingToShipping} className="inline-flex cursor-pointer items-center gap-1 font-medium text-brand-700 hover:underline">
                            <Copy className="size-3" aria-hidden /> Same as billing address
                          </button>
                        ) : f.hint}
                      >
                        {(p) => (
                          <FieldInput
                            field={f}
                            control={p}
                            value={values[f.name]}
                            values={values}
                            record={lookupRecord}
                            errors={errorsFor(f.name)}
                            pipelineId={values.pipelineId as string | null}
                            onChange={(v) => {
                              if (f.type === 'gstin') return onGstin(f, v);
                              if (f.name === 'pipelineId') return setValues((s) => ({ ...s, pipelineId: v, stageId: null }));
                              if (f.name === 'accountId' && meta.features.lines && v !== values.accountId) fillFromAccount.current = !!v;
                              const next = { ...values, [f.name]: v };
                              if (meta.features.lines && (f.name === 'billTo' || f.name === 'shipTo')) void fillParty(f.name, v, next);
                              if (meta.features.lines && f.name === 'endCustomerId' && v !== values.endCustomerId) {
                                // A new end customer refills the side billed or shipped to it; none puts that side back on the account.
                                for (const k of ['billTo', 'shipTo'] as const) {
                                  if (next[k] !== 'End customer') continue;
                                  if (!v) next[k] = 'Account';
                                  void fillParty(k, next[k], next);
                                }
                              }
                              change(next, custom);
                            }}
                          />
                        )}
                      </Field>
                      ) })),
                      ...customItems.map((c) => ({ at: c, item: (
                      <Field key={c.apiName} label={c.label} required={isRequired(`customFields.${c.apiName}`, c.required)} error={errors[`customFields.${c.apiName}`]}
                        hint={c.type === 'FORMULA' ? 'Calculated automatically' : undefined}>
                        {(p) => <CustomFieldInput field={c} control={p} value={custom[c.apiName]} onChange={(v) => change(values, { ...custom, [c.apiName]: v })} />}
                      </Field>
                      ) })),
                    ]).map((column, i) => <div key={i} className="space-y-4">{column}</div>)}
                  </div>
                </Card>
              )}
              {isFirst && participants && (
                <Card>
                  <CardHeader title="Participants" />
                  <div className="px-5 py-4"><ParticipantsEditor value={participants} onChange={setParticipants} /></div>
                </Card>
              )}
              {isFirst && lines && (
                <Card>
                  <CardHeader title="Line items" />
                  <div className="px-5 py-4">
                    <LineItemsEditor lines={lines} onChange={(l) => { setLines(l); clearErrors(['lines']); fillPublisher(l); }} tax={taxInputs} error={linesError}
                      fromOrder={meta.module === 'INVOICE' && !!values.salesOrderId} coverage={meta.module === 'INVOICE'}
                      period={RECURRING.has(String(values.category ?? '')) ? { start: (values.subscriptionStart as string | null) ?? null, end: (values.subscriptionEnd as string | null) ?? null } : null} />
                  </div>
                </Card>
              )}
            </div>
          );
        })}

        {conflict ? (
          <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Someone else changed this {meta.label.toLowerCase()} while you were editing.{' '}
            <Button variant="link" className="h-auto text-amber-900 underline" onClick={() => void queryClient.invalidateQueries({ queryKey: ['records', meta.module, record?.id] })}>
              Load their version
            </Button>{' '}(your unsaved changes will be lost).
          </div>
        ) : save.error && (!Object.keys(errors).length || otherErrors.length) ? (
          <div data-form-error tabIndex={-1}><ErrorAlert error={otherErrors.length ? new Error(otherText.join('; ')) : save.error} /></div>
        ) : Object.keys(errors).length > 0 ? (
          <p role="alert" data-form-error className="text-sm text-red-700">
            Please fix {Object.keys(errors).length === 1 ? 'the highlighted field' : `the ${Object.keys(errors).length} highlighted fields`}.
          </p>
        ) : null}

        <div className="sticky bottom-0 -mx-4 sm:-mx-6 flex justify-end gap-2 border-t border-slate-200/80 bg-white/90 px-4 sm:px-6 py-3 backdrop-blur">
          <Button variant="outline" onClick={() => navigate(-1)}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>

      {prompt && (
        <RuleFieldsDialog
          meta={meta} fields={prompt.fields} record={{ ...values, customFields: custom }}
          title={`Fill in ${prompt.fields.length === 1 ? 'this field' : 'these fields'} to continue`}
          description={`Required by: ${prompt.names.join(', ')}`}
          onCancel={() => { setValues(prompt.undo.values); setCustom(prompt.undo.custom); setPrompt(null); }}
          onSubmit={(a) => { setValues((v) => ({ ...v, ...a.values })); setCustom((c) => ({ ...c, ...a.customFields })); setPrompt(null); }}
        />
      )}
    </div>
  );
}
