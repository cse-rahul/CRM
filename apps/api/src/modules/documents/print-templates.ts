import { amountInWords } from '@crm/money';
import { GST_STATES } from '@crm/gst';
import { Body, Controller, Delete, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { Prisma, type PrintTemplate } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequireSystemPermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { CustomFieldsService } from '../../core/custom-fields/custom-fields.service';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import type { FieldDef } from '../../core/records/fields';
import { moduleDef } from '../../core/records/module-def';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';
import {
  COLUMN_KEYS, COLUMN_LABELS, PRINT_MODULES, SECTION_KEYS, SECTION_LABELS, standardTemplate, TemplateConfig, withDefaults, type PrintModule,
} from './print-template-config';
import { addressText, day, renderInvoicePdf, renderQuotePdf, renderSalesOrderPdf, rupees, type QuoteSnapshot, type RenderExtras } from './quote-pdf';
import { documentSnapshot } from './document-snapshot';

type Row = Record<string, unknown>;
const zModule = z.string().transform((v) => v.toUpperCase()).pipe(z.enum(PRINT_MODULES));

const TemplateBody = z.object({
  module: z.enum(PRINT_MODULES),
  name: z.string().trim().min(1, 'Name the template').max(80),
  isDefault: z.boolean().default(false),
  config: TemplateConfig,
}).strict();
type TemplateBody = z.infer<typeof TemplateBody>;
const TemplatePatch = TemplateBody.omit({ module: true }).partial().strict();
type TemplatePatch = z.infer<typeof TemplatePatch>;
const PreviewBody = z.object({ module: z.enum(PRINT_MODULES), config: TemplateConfig, recordId: z.string().uuid().optional() }).strict();

/** One merge field: what to type ({{Account.name}}) and what it means. */
export interface MergeField { key: string; label: string }
export interface MergeGroup { group: string; fields: MergeField[] }

/** A field's value as printed: dates as 05-Jan-2027, money in rupees, lookups by name, states by name. */
function fieldText(f: Pick<FieldDef, 'type' | 'name'> & { lookup?: { relation: string } }, row: Row): string {
  const v = row[f.name];
  if (f.type === 'lookup') {
    const rel = row[f.lookup?.relation ?? ''] as Row | null | undefined;
    if (!rel) return '';
    return ['primaryDomain', 'name', 'number', 'title', 'legalName'].map((k) => rel[k]).find((x) => typeof x === 'string' && x) as string
      ?? [rel.firstName, rel.lastName].filter(Boolean).join(' ');
  }
  if (v === null || v === undefined || v === '') return '';
  switch (f.type) {
    case 'date': return day(String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
    case 'datetime': return day((v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));
    case 'currency': return rupees(String(v));
    case 'percent': return `${Number(v)}%`;
    case 'quantity': return String(Number(v));
    case 'boolean': return v ? 'Yes' : 'No';
    case 'state': return GST_STATES[String(v)]?.name ?? String(v);
    case 'address': {
      const a = v as { stateCode?: string };
      return [addressText(a), a.stateCode ? GST_STATES[a.stateCode]?.name : null].filter(Boolean).join(', ');
    }
    default: return Array.isArray(v) ? v.join(', ') : String(v);
  }
}

function customText(type: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'BOOLEAN') return v ? 'Yes' : 'No';
  if (type === 'DATE') return day(String(v).slice(0, 10));
  if (type === 'CURRENCY') return rupees(String(v));
  return Array.isArray(v) ? v.join(', ') : String(v);
}

const PEOPLE: MergeField[] = [
  { key: 'Owner.name', label: 'Owner name' }, { key: 'Owner.email', label: 'Owner email' },
  { key: 'User.name', label: 'Your name (who prints or sends)' }, { key: 'User.email', label: 'Your email' },
];
const COMPANY: MergeField[] = [
  { key: 'Company.legalName', label: 'Legal name' }, { key: 'Company.tradeName', label: 'Trade name' }, { key: 'Company.gstin', label: 'GSTIN' },
  { key: 'Company.pan', label: 'PAN' }, { key: 'Company.address', label: 'Address' }, { key: 'Company.email', label: 'Email' },
  { key: 'Company.phone', label: 'Phone' }, { key: 'Company.lutNumber', label: 'LUT number' }, { key: 'Org.name', label: 'Organisation name' },
];
const OTHER: MergeField[] = [
  { key: 'Totals.amountInWords', label: 'Total in words' }, { key: 'Today', label: "Today's date" }, { key: 'Version', label: 'Quote version' },
  { key: 'EndCustomer.name', label: 'End customer' }, { key: 'Contact.fullName', label: 'Contact full name' },
];
const LINKED: { prefix: string; module: 'ACCOUNT' | 'CONTACT' | 'DEAL'; field: string }[] = [
  { prefix: 'Account', module: 'ACCOUNT', field: 'accountId' },
  { prefix: 'Contact', module: 'CONTACT', field: 'contactId' },
  { prefix: 'Deal', module: 'DEAL', field: 'dealId' },
];

@Injectable()
export class PrintTemplatesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly access: AccessService,
    private readonly customFields: CustomFieldsService,
  ) {}

  // ─────────────── Templates ───────────────

  private present(t: PrintTemplate) {
    return { id: t.id, module: t.module, name: t.name, isDefault: t.isDefault, config: withDefaults(t.module as PrintModule, t.config), updatedAt: t.updatedAt };
  }

  /** A module's templates (every one, for Settings and for picking one to print with). */
  async list(module: PrintModule) {
    const rows = await this.db.tx((tx) => tx.printTemplate.findMany({ where: { module }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] }));
    return { standard: standardTemplate(module), items: rows.map((t) => this.present(t)) };
  }

  async get(id: string) {
    const t = await this.db.tx((tx) => tx.printTemplate.findUnique({ where: { id } }));
    if (!t) throw AppError.notFound('Template not found');
    return this.present(t);
  }

  private duplicate(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw AppError.conflict('DUPLICATE', 'A template with this name already exists', { fields: ['name'] });
    }
    throw e;
  }

  async create(body: TemplateBody) {
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      if (body.isDefault) await tx.printTemplate.updateMany({ where: { module: body.module, isDefault: true }, data: { isDefault: false } });
      const t = await tx.printTemplate.create({ data: { tenantId, module: body.module, name: body.name, isDefault: body.isDefault, config: body.config } }).catch((e) => this.duplicate(e));
      return this.present(t);
    });
  }

  async update(id: string, patch: TemplatePatch) {
    return this.db.tx(async (tx) => {
      const t = await tx.printTemplate.findUnique({ where: { id } });
      if (!t) throw AppError.notFound('Template not found');
      if (patch.isDefault) await tx.printTemplate.updateMany({ where: { module: t.module, isDefault: true, id: { not: id } }, data: { isDefault: false } });
      const next = await tx.printTemplate.update({
        where: { id },
        data: { ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}), ...(patch.config ? { config: patch.config } : {}) },
      }).catch((e) => this.duplicate(e));
      return this.present(next);
    });
  }

  async remove(id: string) {
    await this.db.tx(async (tx) => {
      if (!(await tx.printTemplate.deleteMany({ where: { id } })).count) throw AppError.notFound('Template not found');
    });
  }

  /** The template to print with: the one picked, else the module's default, else the standard layout. */
  async resolve(module: PrintModule, templateId?: string | null): Promise<QuoteSnapshot['template']> {
    const t = await this.db.tx((tx) => (templateId
      ? tx.printTemplate.findFirst({ where: { id: templateId, module } })
      : tx.printTemplate.findFirst({ where: { module, isDefault: true } })));
    if (templateId && !t) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown template', [{ path: 'templateId', message: 'Choose a template of this module' }]);
    return t ? { id: t.id, name: t.name, config: withDefaults(module, t.config) } : null;
  }

  // ─────────────── Merge fields ───────────────

  /** Every merge field a module's templates can use: the document's own fields and custom fields, its account, contact and deal, the company. */
  async mergeFields(module: PrintModule): Promise<MergeGroup[]> {
    const def = moduleDef(module)!;
    const own = async (m: Parameters<typeof moduleDef>[0], prefix: string) => {
      const d = moduleDef(m)!;
      const std = d.fields.filter((f) => f.section !== 'System' && f.name !== 'customFields').map((f) => ({ key: `${prefix}.${f.name}`, label: f.label }));
      const custom = (await this.customFields.definitions(m)).map((c) => ({ key: `${prefix}.custom.${c.apiName}`, label: `${c.label} (custom)` }));
      return [...std, ...custom];
    };
    return [
      { group: def.label, fields: [...await own(module, 'Document'), { key: 'Document.lineCount', label: 'Number of lines' }] },
      ...await Promise.all(LINKED.map(async (l) => ({ group: moduleDef(l.module)!.label, fields: await own(l.module, l.prefix) }))),
      { group: 'People', fields: PEOPLE },
      { group: 'Your company', fields: COMPANY },
      { group: 'Other', fields: OTHER },
    ];
  }

  /** The merge values of one record: its fields, the account, contact and deal it names (as far as the person may see them), the company. */
  async mergeValues(module: PrintModule, row: Row): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const put = async (m: Parameters<typeof moduleDef>[0], prefix: string, r: Row) => {
      const d = moduleDef(m)!;
      for (const f of d.fields) {
        if (f.section === 'System' || f.name === 'customFields') continue;
        out[`${prefix}.${f.name}`] = fieldText(f, r);
      }
      const cf = (r.customFields ?? {}) as Row;
      for (const c of await this.customFields.definitions(m)) out[`${prefix}.custom.${c.apiName}`] = customText(c.type, cf[c.apiName]);
    };
    await put(module, 'Document', row);
    out['Document.number'] ||= 'Draft';
    out['Document.lineCount'] = String(((row.lines as unknown[]) ?? []).length);
    for (const l of LINKED) {
      const id = row[l.field];
      if (typeof id !== 'string' || !(await this.access.can(l.module, 'view'))) continue;
      const linked = await this.records.get(l.module, id).catch(() => null);
      if (linked) await put(l.module, l.prefix, linked);
    }
    out['Contact.fullName'] = [out['Contact.firstName'], out['Contact.lastName']].filter(Boolean).join(' ');
    const p = RequestContext.principal();
    const { owner, me, entity, tenant } = await this.db.tx(async (tx: Tx) => ({
      owner: row.ownerId ? await tx.user.findUnique({ where: { id: String(row.ownerId) }, select: { name: true, email: true } }) : null,
      me: await tx.user.findUnique({ where: { id: p.userId }, select: { name: true, email: true } }),
      entity: row.entityId ? await tx.issuingEntity.findUnique({ where: { id: String(row.entityId) } }) : null,
      tenant: await tx.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { name: true } }),
    }));
    Object.assign(out, { 'Owner.name': owner?.name ?? '', 'Owner.email': owner?.email ?? '', 'User.name': me?.name ?? '', 'User.email': me?.email ?? '' });
    Object.assign(out, {
      'Company.legalName': entity?.legalName ?? tenant.name, 'Company.tradeName': entity?.tradeName ?? '', 'Company.gstin': entity?.gstin ?? '',
      'Company.pan': entity?.pan ?? '', 'Company.email': entity?.email ?? '', 'Company.phone': entity?.phone ?? '', 'Company.lutNumber': entity?.lutNumber ?? '',
      'Company.address': entity ? [entity.addressLine1, entity.addressLine2, `${entity.city} ${entity.pincode}`].filter(Boolean).join(', ') : '',
      'Org.name': tenant.name,
      'EndCustomer.name': ((row.endCustomer as Row | null)?.name as string | undefined) ?? '',
      'Totals.amountInWords': amountInWords(String(row.grandTotal ?? '0')),
      Today: day(new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)),
    });
    return out;
  }

  // ─────────────── Printing ───────────────

  async logo(): Promise<RenderExtras['logo']> {
    const l = await this.db.tx((tx) => tx.tenantLogo.findUnique({ where: { tenantId: RequestContext.principal().tenantId } }));
    return l ? { data: Buffer.from(l.data), mimeType: l.mimeType } : null;
  }

  /** A record's snapshot with its merge values and the template to print it with. */
  async snapshot(module: PrintModule, row: Row, revision: number, templateId?: string | null): Promise<QuoteSnapshot> {
    const [template, merge] = await Promise.all([this.resolve(module, templateId), this.mergeValues(module, row)]);
    return { ...(await this.db.tx((tx) => documentSnapshot(tx, row, revision))), merge, template };
  }

  /** A record printed with a template (the default one when none is named): PDF and file name. */
  async pdf(module: PrintModule, row: Row, templateId?: string | null): Promise<{ pdf: Buffer; filename: string }> {
    const [s, logo] = await Promise.all([this.snapshot(module, row, 1, templateId), this.logo()]);
    const noun = module === 'SALES_ORDER' ? 'sales-order' : module === 'INVOICE' ? 'invoice' : 'quote';
    return { pdf: await this.render(module, s, logo), filename: `${String(row.number ?? noun).replace(/[^\w.-]+/g, '-')}.pdf` };
  }

  render(module: PrintModule, s: QuoteSnapshot, logo: RenderExtras['logo']): Promise<Buffer> {
    const r = module === 'QUOTE' ? renderQuotePdf : module === 'INVOICE' ? renderInvoicePdf : renderSalesOrderPdf;
    return r(s, { logo });
  }

  /** A design printed before saving it: on the record given, else the module's latest one, else a sample. */
  async preview(body: z.infer<typeof PreviewBody>): Promise<Buffer> {
    const module = body.module;
    let row: Row | null = null;
    if (body.recordId) row = await this.records.get(module, body.recordId);
    else if (await this.access.can(module, 'view')) {
      const latest = await this.db.tx((tx) => (tx[moduleDef(module)!.delegate as 'quote'] as unknown as { findFirst: (a: object) => Promise<{ id: string } | null> })
        .findFirst({ where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { id: true } }));
      if (latest) row = await this.records.get(module, latest.id);
    }
    const template = { id: null, name: 'Preview', config: body.config };
    const s: QuoteSnapshot = row
      ? { ...(await this.db.tx((tx) => documentSnapshot(tx, row!, 1))), merge: await this.mergeValues(module, row), template }
      : { ...SAMPLE, template };
    return this.render(module, s, await this.logo());
  }

  catalog() {
    return {
      columns: COLUMN_KEYS.map((key) => ({ key, label: COLUMN_LABELS[key] })),
      sections: SECTION_KEYS.map((key) => ({ key, label: SECTION_LABELS[key] })),
    };
  }
}

/** What a preview prints when the organisation has no record of the module yet. */
const SAMPLE: QuoteSnapshot = {
  revision: 1, generatedAt: new Date(0).toISOString(),
  quote: {
    id: 'sample', number: 'SAMPLE/0001', subject: 'Microsoft 365 for Contoso', quoteDate: '2027-01-05', validUntil: '2027-01-20', status: 'Draft',
    category: 'Software', subscriptionStart: '2027-01-05', subscriptionEnd: '2028-01-04', customerGstin: '27AAPFU0939F1ZV', placeOfSupply: 'Maharashtra (27)', taxMode: 'INTRA',
    billingAddress: { line1: '1 MG Road', city: 'Mumbai', pincode: '400001', stateCode: '27' }, shippingAddress: { line1: '1 MG Road', city: 'Mumbai', pincode: '400001', stateCode: '27' },
    billTo: 'Account', shipTo: 'Account',
    subTotal: '120000.00', discountTotal: '0.00', taxableTotal: '120000.00', cgstTotal: '10800.00', sgstTotal: '10800.00', igstTotal: '0.00', grandTotal: '141600.00',
    terms: 'Payment within 15 days.', notes: null,
  },
  account: { id: 'a', name: 'Contoso India Pvt Ltd' }, endCustomer: null, cloudTenant: null,
  entity: { legalName: 'Your Company Pvt Ltd', gstin: '27AAPFU0939F1ZV', address: '1 Business Park, Mumbai 400001' },
  lines: [{
    description: 'Microsoft 365 Business Standard', hsnSac: '997331', quantity: '10', unit: 'Users', unitPrice: '12000.00', discountPercent: '0', taxRate: '18',
    taxable: '120000.00', total: '141600.00', billingTerm: 'Annual', serviceStart: '2027-01-05', termEnd: '2028-01-04', snapshot: null,
  }],
  merge: { 'Account.name': 'Contoso India Pvt Ltd', 'Contact.firstName': 'Asha', 'Contact.fullName': 'Asha Rao', 'Owner.name': 'Your name' },
};

@Controller()
export class PrintTemplatesController {
  constructor(private readonly templates: PrintTemplatesService, private readonly access: AccessService) {}

  /** A module's templates, for anyone who may see the module (to pick one when printing or emailing). */
  @Get('print-templates')
  async list(@Query('module', new ZodPipe(zModule)) module: PrintModule) {
    await this.access.assertCan(module, 'view');
    return this.templates.list(module);
  }

  @Get('print-templates/merge-fields')
  @RequireSystemPermission('settings.manage')
  mergeFields(@Query('module', new ZodPipe(zModule)) module: PrintModule) { return this.templates.mergeFields(module); }

  @Get('print-templates/catalog')
  @RequireSystemPermission('settings.manage')
  catalog() { return this.templates.catalog(); }

  @Get('admin/print-templates/:id')
  @RequireSystemPermission('settings.manage')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.templates.get(id); }

  @Post('admin/print-templates')
  @RequireSystemPermission('settings.manage')
  create(@Body(new ZodPipe(TemplateBody)) body: TemplateBody) { return this.templates.create(body); }

  @Patch('admin/print-templates/:id')
  @RequireSystemPermission('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TemplatePatch)) body: TemplatePatch) { return this.templates.update(id, body); }

  @Delete('admin/print-templates/:id')
  @HttpCode(204)
  @RequireSystemPermission('settings.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) { await this.templates.remove(id); }

  @Post('admin/print-templates/preview')
  @HttpCode(200)
  @RequireSystemPermission('settings.manage')
  @Header('X-Content-Type-Options', 'nosniff')
  async preview(@Body(new ZodPipe(PreviewBody)) body: z.infer<typeof PreviewBody>) {
    return new StreamableFile(await this.templates.preview(body), { type: 'application/pdf', disposition: 'inline; filename="preview.pdf"' });
  }
}
