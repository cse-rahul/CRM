import { Body, Controller, Get, Injectable, Param, Put } from '@nestjs/common';
import type { CustomFieldDefinition, CustomFieldType } from '@prisma/client';
import { Decimal } from '@crm/money';
import { z } from 'zod';
import { RequireSystemPermission } from '../access/decorators';
import { AccessService } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { RequestContext } from '../context/request-context';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { LayoutsService } from '../layouts/layouts';
import type { FieldDef } from '../records/fields';
import { moduleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';

const CF = 'customFields.';

/** The conversions the app performs. Mapping fills custom fields of the record made; nothing else. */
export const CONVERSION_PATHS = [
  { source: 'LEAD', target: 'ACCOUNT' },
  { source: 'LEAD', target: 'CONTACT' },
  { source: 'LEAD', target: 'DEAL' },
  { source: 'DEAL', target: 'QUOTE' },
  { source: 'QUOTE', target: 'SALES_ORDER' },
  { source: 'QUOTE', target: 'INVOICE' },
  { source: 'SALES_ORDER', target: 'INVOICE' },
] as const satisfies readonly { source: ModuleName; target: ModuleName }[];
type Path = (typeof CONVERSION_PATHS)[number];

/** A standard field the app copies itself. `derived` ones are worked out in code (shown, not copied as is). */
export interface SystemCopy { from: string; to: string; derived?: string }

/** Header fields a quote or sales order passes to the order or invoice made from it. Line items, with their prices, billing terms, service dates and subscriptions, always go across unchanged. */
export const DOCUMENT_CARRIED_FIELDS = [
  'subject', 'category', 'subscriptionStart', 'subscriptionEnd', 'entityId', 'accountId', 'contactId', 'customerGstin',
  'billingStateCode', 'shippingStateCode', 'billingAddress', 'shippingAddress', 'terms', 'notes', 'territoryId',
  'endCustomerId', 'cloudTenantId', 'billTo', 'shipTo', 'licencePublisher',
] as const;
const docCopies = (extra: SystemCopy[]): SystemCopy[] => [
  ...DOCUMENT_CARRIED_FIELDS.map((f) => ({ from: f, to: f })), { from: 'dealId', to: 'dealId' }, ...extra,
  { from: 'lines', to: 'lines', derived: 'Line items with price, discount, tax, billing term and service dates' },
];

/**
 * What every conversion copies by itself. The lead conversion copies the plain pairs with copyFields();
 * the derived ones are computed there. The mapping screen shows these as fixed.
 */
export const SYSTEM_COPIES: Record<string, SystemCopy[]> = {
  'LEAD>ACCOUNT': [
    { from: 'company', to: 'name', derived: 'Company, or the lead name when there is none' },
    { from: 'phone', to: 'phone' }, { from: 'website', to: 'website' }, { from: 'industry', to: 'industry' }, { from: 'gstin', to: 'gstin' },
    { from: 'email', to: 'email' }, { from: 'annualRevenue', to: 'annualRevenue' }, { from: 'employees', to: 'employees' },
    { from: 'address', to: 'billingAddress' }, { from: 'address', to: 'billingStateCode', derived: 'The state of the address' },
    { from: 'territoryId', to: 'territoryId' },
  ],
  'LEAD>CONTACT': [
    { from: 'salutation', to: 'salutation' }, { from: 'firstName', to: 'firstName' }, { from: 'lastName', to: 'lastName' },
    { from: 'title', to: 'title' }, { from: 'email', to: 'email' }, { from: 'phone', to: 'phone' }, { from: 'mobile', to: 'mobile' },
    { from: 'leadSource', to: 'leadSource' }, { from: 'address', to: 'mailingAddress' }, { from: 'description', to: 'description' },
    { from: 'territoryId', to: 'territoryId' },
  ],
  'LEAD>DEAL': [{ from: 'leadSource', to: 'leadSource' }, { from: 'territoryId', to: 'territoryId' }],
  // A quote started from a deal (its Quotes list): filled in on the form, where it can still be changed.
  'DEAL>QUOTE': [
    { from: 'name', to: 'subject' }, { from: 'id', to: 'dealId', derived: 'Link to the deal' },
    { from: 'accountId', to: 'accountId' }, { from: 'contactId', to: 'contactId' },
    { from: 'endCustomerId', to: 'endCustomerId' }, { from: 'cloudTenantId', to: 'cloudTenantId' },
    { from: 'category', to: 'category' }, { from: 'licencePublisher', to: 'licencePublisher' },
  ],
  'QUOTE>SALES_ORDER': docCopies([{ from: 'id', to: 'quoteId', derived: 'Link to the quote' }]),
  'QUOTE>INVOICE': docCopies([{ from: 'id', to: 'quoteId', derived: 'Link to the quote' }]),
  'SALES_ORDER>INVOICE': docCopies([{ from: 'id', to: 'salesOrderId', derived: 'Link to the sales order' }, { from: 'quoteId', to: 'quoteId' }]),
};

/** The plain (not derived) system copies of a path, as target → value, skipping empty values. */
export function copyFields(source: Record<string, unknown>, path: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of SYSTEM_COPIES[path] ?? []) {
    if (c.derived) continue;
    const v = source[c.from];
    if (v !== undefined && v !== null && v !== '') out[c.to] = v;
  }
  return out;
}

// ───────────── Compatibility ─────────────

/** What kind of value a field holds, for deciding which source may fill which target. */
type Kind = 'text' | 'email' | 'phone' | 'url' | 'number' | 'decimal' | 'date' | 'datetime' | 'boolean' | 'picklist' | 'multi' | `lookup:${string}`;

const STANDARD_KIND: Partial<Record<FieldDef['type'], Kind>> = {
  text: 'text', textarea: 'text', gstin: 'text', pan: 'text', state: 'text', email: 'email', phone: 'phone', url: 'url',
  integer: 'number', quantity: 'number', currency: 'decimal', percent: 'decimal',
  date: 'date', datetime: 'datetime', boolean: 'boolean', picklist: 'picklist',
};
const CUSTOM_KIND: Partial<Record<CustomFieldType, Kind>> = {
  TEXT: 'text', TEXTAREA: 'text', EMAIL: 'email', PHONE: 'phone', URL: 'url', NUMBER: 'number', DECIMAL: 'decimal', CURRENCY: 'decimal',
  DATE: 'date', DATETIME: 'datetime', BOOLEAN: 'boolean', PICKLIST: 'picklist', MULTI_PICKLIST: 'multi',
};
/** Kinds each target type accepts. Values are still checked one by one when a record converts. */
const ACCEPTS: Record<Exclude<CustomFieldType, 'FORMULA' | 'LOOKUP'>, Kind[]> = {
  TEXT: ['text', 'email', 'phone', 'url', 'picklist', 'number', 'decimal', 'date'],
  TEXTAREA: ['text', 'email', 'phone', 'url', 'picklist', 'number', 'decimal', 'date'],
  EMAIL: ['email'], PHONE: ['phone'], URL: ['url'],
  NUMBER: ['number'], DECIMAL: ['number', 'decimal'], CURRENCY: ['number', 'decimal'],
  DATE: ['date', 'datetime'], DATETIME: ['datetime', 'date'], BOOLEAN: ['boolean'],
  PICKLIST: ['picklist', 'text'], MULTI_PICKLIST: ['multi', 'picklist'],
};
const lookupTarget = (d: CustomFieldDefinition) => (d.options as { targetModule?: string } | null)?.targetModule;
const kindOfCustom = (d: CustomFieldDefinition): Kind | undefined =>
  d.type === 'LOOKUP' ? `lookup:${lookupTarget(d)}` : CUSTOM_KIND[d.type];
const acceptsOf = (d: CustomFieldDefinition): Kind[] =>
  d.type === 'FORMULA' ? [] : d.type === 'LOOKUP' ? [`lookup:${lookupTarget(d)}`] : ACCEPTS[d.type];

/** A stored value made into what the target type takes as input. */
function convertValue(v: unknown, kind: Kind, target: CustomFieldDefinition): unknown {
  if (v === null || v === undefined || v === '') return undefined;
  const ymd = (x: unknown) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10));
  // Date-times become the date in India.
  const istDate = (x: unknown) => new Date(new Date(x as string).getTime() + 330 * 60_000).toISOString().slice(0, 10);
  switch (target.type) {
    case 'TEXT': case 'TEXTAREA':
      return kind === 'date' ? ymd(v) : String(v);
    case 'NUMBER': return Number(v);
    case 'DECIMAL': case 'CURRENCY': {
      const scale = target.type === 'CURRENCY' ? 2 : (target.options as { scale?: number } | null)?.scale ?? 2;
      try { return new Decimal(String(v)).toDecimalPlaces(scale).toFixed(scale); } catch { return undefined; }
    }
    case 'DATE': return kind === 'datetime' ? istDate(v instanceof Date ? v.toISOString() : v) : ymd(v);
    case 'DATETIME': return kind === 'date' ? `${ymd(v)}T00:00:00+05:30` : (v instanceof Date ? v.toISOString() : String(v));
    case 'MULTI_PICKLIST': return Array.isArray(v) ? v : [String(v)];
    default: return v;
  }
}

// ───────────── Service ─────────────

interface Pair { from: string; to: string }
interface SourceField { key: string; label: string; kind: Kind }

/**
 * Conversion mapping (Settings → Conversion mapping): which source fields fill which custom fields of the record
 * a conversion makes. Targets are custom fields only, never formulas, so the fields the app relies on (GST,
 * pricing, billing terms, service dates, prorata and line items) are always copied by the app and never
 * overwritten. A value the target cannot take (a picklist value it lacks, text too long) is left out rather
 * than stopping the conversion; fields the converting user cannot see or edit are left out too.
 */
@Injectable()
export class ConversionMappingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly customFields: CustomFieldsService,
    private readonly access: AccessService,
    private readonly layouts: LayoutsService,
  ) {}

  private path(source: string, target: string): Path {
    const p = CONVERSION_PATHS.find((x) => x.source === source && x.target === target);
    if (!p) throw AppError.notFound('No such conversion');
    return p;
  }

  /** Fields a mapping may read: one-line standard fields (not System ones) and custom fields (not formulas). */
  private async sourceFields(module: ModuleName): Promise<SourceField[]> {
    const def = moduleDef(module)!;
    const [layout, defs] = await Promise.all([this.layouts.effective(module), this.customFields.definitions(module)]);
    const standard = def.fields.flatMap((f): SourceField[] => {
      if (f.section === 'System') return [];
      const kind: Kind | undefined = f.type === 'lookup' && f.lookup ? `lookup:${f.lookup.module}` : STANDARD_KIND[f.type];
      return kind ? [{ key: f.name, label: layout.labels[f.name] ?? f.label, kind }] : [];
    });
    const custom = defs.flatMap((d): SourceField[] => {
      const kind = kindOfCustom(d);
      return kind ? [{ key: CF + d.apiName, label: d.label, kind }] : [];
    });
    return [...standard, ...custom];
  }

  /** Saved pairs still valid now: both fields exist and still fit (a field deleted or retyped since drops out). */
  private valid(pairs: Pair[], sources: SourceField[], targets: CustomFieldDefinition[]): Pair[] {
    const src = new Map(sources.map((s) => [s.key, s]));
    const tgt = new Map(targets.map((t) => [t.apiName, t]));
    const seen = new Set<string>();
    return pairs.filter((p) => {
      const s = src.get(p.from); const t = tgt.get(p.to);
      if (!s || !t || seen.has(p.to) || !acceptsOf(t).includes(s.kind)) return false;
      seen.add(p.to);
      return true;
    });
  }

  private async stored(p: Path): Promise<Pair[]> {
    const row = await this.db.tx((tx) => tx.conversionMapping.findUnique({
      where: { tenantId_source_target: { tenantId: RequestContext.principal().tenantId, source: p.source, target: p.target } },
    }));
    return (row?.fields as unknown as Pair[] | undefined) ?? [];
  }

  private async describe(p: Path) {
    const [sources, targets, pairs, targetLayout] = await Promise.all([
      this.sourceFields(p.source), this.customFields.definitions(p.target), this.stored(p), this.layouts.effective(p.target),
    ]);
    const srcDef = moduleDef(p.source)!; const tgtDef = moduleDef(p.target)!;
    const srcLabels = new Map(sources.map((s) => [s.key, s.label]));
    const tgtLabel = (k: string) => targetLayout.labels[k] ?? tgtDef.fields.find((f) => f.name === k)?.label ?? k;
    return {
      source: p.source, target: p.target, sourceLabel: srcDef.label, targetLabel: tgtDef.label,
      sourceFields: sources,
      targetFields: targets.filter((t) => t.type !== 'FORMULA').map((t) => ({
        key: t.apiName, label: t.label, type: t.type, required: t.required, accepts: acceptsOf(t),
      })),
      mappings: this.valid(pairs, sources, targets),
      system: (SYSTEM_COPIES[`${p.source}>${p.target}`] ?? []).map((c) => ({
        from: srcLabels.get(c.from) ?? srcDef.fields.find((f) => f.name === c.from)?.label ?? (c.from === 'lines' ? 'Line items' : c.from === 'id' ? srcDef.label : c.from),
        to: c.to === 'lines' ? 'Line items' : tgtLabel(c.to), note: c.derived,
      })),
    };
  }

  /** Every conversion with its fields, the organisation's mapping and what the app copies itself. */
  async all() {
    return Promise.all(CONVERSION_PATHS.map((p) => this.describe(p)));
  }

  async save(source: string, target: string, body: MappingBody) {
    const p = this.path(source, target);
    const [sources, targets] = await Promise.all([this.sourceFields(p.source), this.customFields.definitions(p.target)]);
    const src = new Map(sources.map((s) => [s.key, s]));
    const tgt = new Map(targets.map((t) => [t.apiName, t]));
    const seen = new Set<string>();
    body.fields.forEach((f, i) => {
      const fail = (message: string) => { throw AppError.badRequest('VALIDATION_FAILED', message, [{ path: `fields.${i}`, message }]); };
      const t = tgt.get(f.to); const s = src.get(f.from);
      if (!t) fail(`${f.to} is not a custom field of ${moduleDef(p.target)!.plural.toLowerCase()}`);
      if (t!.type === 'FORMULA') fail(`${t!.label} is calculated, so nothing can be mapped to it`);
      if (seen.has(f.to)) fail(`${t!.label} is mapped twice`);
      if (!s) fail(`Unknown field ${f.from}`);
      if (!acceptsOf(t!).includes(s!.kind)) fail(`${s!.label} cannot fill ${t!.label}: the types do not match`);
      seen.add(f.to);
    });
    const pr = RequestContext.principal();
    await this.db.tx((tx) => tx.conversionMapping.upsert({
      where: { tenantId_source_target: { tenantId: pr.tenantId, source: p.source, target: p.target } },
      create: { tenantId: pr.tenantId, source: p.source, target: p.target, fields: body.fields, updatedBy: pr.userId },
      update: { fields: body.fields, updatedBy: pr.userId },
    }));
    return this.describe(p);
  }

  /**
   * The custom field values a conversion gives the record it makes, from the source record as stored.
   * Leaves out values the target cannot take and fields the caller cannot see (source) or edit (target).
   */
  async apply(source: ModuleName, target: ModuleName, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const p = CONVERSION_PATHS.find((x) => x.source === source && x.target === target);
    if (!p) return {};
    const pairs = await this.stored(p);
    if (!pairs.length) return {};
    const [sources, targets, hidden, targetAccess] = await Promise.all([
      this.sourceFields(source), this.customFields.definitions(target), this.access.hiddenFields(source), this.access.fieldAccess(target),
    ]);
    const kinds = new Map(sources.map((s) => [s.key, s.kind]));
    const tgt = new Map(targets.map((t) => [t.apiName, t]));
    const stored = (row.customFields ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const pair of this.valid(pairs, sources, targets)) {
      if (hidden.has(pair.from)) continue;
      const writable = targetAccess.get(CF + pair.to);
      if (writable === 'HIDDEN' || writable === 'READ') continue;
      const raw = pair.from.startsWith(CF) ? stored[pair.from.slice(CF.length)] : row[pair.from];
      const def = tgt.get(pair.to)!;
      const value = convertValue(raw, kinds.get(pair.from)!, def);
      if (value !== undefined && (await this.customFields.accepts(def, value))) out[pair.to] = value;
    }
    return out;
  }
}

const FieldKey = z.string().regex(/^(customFields\.)?[A-Za-z_][A-Za-z0-9_]*$/, 'Not a field name');
const MappingBody = z.object({
  fields: z.array(z.object({ from: FieldKey, to: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Not a custom field name') }).strict()).max(200),
}).strict();
type MappingBody = z.infer<typeof MappingBody>;

@Controller('admin/conversion-mappings')
@RequireSystemPermission('settings.manage')
export class ConversionMappingController {
  constructor(private readonly mappings: ConversionMappingService) {}

  @Get()
  all() { return this.mappings.all(); }

  @Put(':source/:target')
  save(@Param('source') source: string, @Param('target') target: string, @Body(new ZodPipe(MappingBody)) body: MappingBody) {
    return this.mappings.save(source.toUpperCase(), target.toUpperCase(), body);
  }
}
