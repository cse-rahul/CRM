import { randomUUID } from 'node:crypto';
import { Body, Controller, HttpCode, Injectable, Param, ParseUUIDPipe, Post, type OnModuleInit } from '@nestjs/common';
import { computeLineTax, determineTax, totalDocument, type LineTax } from '@crm/gst';
import { Decimal, percentOf, round, sum } from '@crm/money';
import type { DocumentType } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import type { ModuleName } from '../../core/access/catalog';
import { RequirePermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { NumberingService } from '../../core/numbering/numbering.service';
import { serialize, type FieldDef } from '../../core/records/fields';
import { moduleDef, type WriteContext } from '../../core/records/module-def';
import { delegateOf, RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';
import type { LineInput } from '../defs';

type DocModule = 'QUOTE' | 'SALES_ORDER' | 'INVOICE';
type Row = Record<string, unknown>;

interface LineDelegate {
  findMany(args: unknown): Promise<Row[]>;
  create(args: unknown): Promise<Row>;
  update(args: unknown): Promise<Row>;
  deleteMany(args: unknown): Promise<{ count: number }>;
}

const DOCS: Record<DocModule, { lines: string; parentKey: string; dateField: string; docType: DocumentType; numberOnCreate: boolean }> = {
  QUOTE: { lines: 'quoteLine', parentKey: 'quoteId', dateField: 'quoteDate', docType: 'QUOTE', numberOnCreate: true },
  SALES_ORDER: { lines: 'salesOrderLine', parentKey: 'salesOrderId', dateField: 'orderDate', docType: 'SALES_ORDER', numberOnCreate: true },
  INVOICE: { lines: 'invoiceLine', parentKey: 'invoiceId', dateField: 'invoiceDate', docType: 'INVOICE', numberOnCreate: false },
};

/** Fields an issued invoice may still change: nothing that affects tax, amounts or the parties. */
const ISSUED_EDITABLE = new Set(['dueDate', 'notes', 'terms', 'customFields', 'ownerId', 'territoryId']);

const LINE_FIELDS: FieldDef[] = [
  { name: 'quantity', label: 'Quantity', type: 'quantity', section: '' },
  ...['unitPrice', 'taxable', 'cgst', 'sgst', 'igst', 'total'].map((name): FieldDef => ({ name, label: name, type: 'currency', section: '' })),
  ...['discountPercent', 'taxRate'].map((name): FieldDef => ({ name, label: name, type: 'percent', section: '' })),
];

const TAX_ERRORS: Record<string, string> = {
  INVALID_CUSTOMER_GSTIN: 'The customer GSTIN is not valid',
  MISSING_PLACE_OF_SUPPLY: 'Set the billing state (or the customer GSTIN) so the place of supply is known',
  INVALID_ENTITY_STATE: 'The issuing GSTIN has an invalid state code',
  SEZ_NEEDS_GSTIN: 'An SEZ customer needs a GSTIN',
};

interface ComputedLine extends LineInput {
  tax: LineTax;
}

/** Calendar date as YYYY-MM-DD, from a Date column or a string. */
const ymd = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const D = (v: Decimal) => new Prisma.Decimal(v.toFixed(2));

/**
 * Quotes, sales orders and invoices: line items, GST (via @crm/gst), document numbers, conversion
 * between documents and issuing invoices. Plugs into the record engine as hooks, so every document
 * also gets scope, field access, custom fields, audit and search from the engine.
 */
@Injectable()
export class DocumentsService implements OnModuleInit {
  private readonly computed = new WeakMap<object, ComputedLine[]>();

  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
    private readonly numbering: NumberingService,
  ) {}

  onModuleInit(): void {
    for (const m of Object.keys(DOCS) as DocModule[]) {
      moduleDef(m)!.hooks = {
        beforeWrite: (ctx) => this.prepare(m, ctx),
        afterWrite: (ctx) => this.writeLines(m, ctx.tx, ctx.id, this.computed.get(ctx.input)),
        detail: async (tx, row) => ({ lines: await this.lines(m, tx, row.id as string) }),
        beforeDelete: async (_tx, row) => {
          if (m === 'INVOICE' && row.status !== 'Draft') {
            throw AppError.conflict('INVOICE_ISSUED', 'An issued invoice cannot be deleted; raise a credit note instead');
          }
        },
      };
    }
  }

  private lineDelegate(tx: Tx, m: DocModule): LineDelegate {
    return (tx as unknown as Record<string, LineDelegate>)[DOCS[m].lines]!;
  }

  async lines(m: DocModule, tx: Tx, id: string): Promise<Row[]> {
    const rows = await this.lineDelegate(tx, m).findMany({
      where: { [DOCS[m].parentKey]: id },
      orderBy: { sortOrder: 'asc' },
      include: { product: { select: { id: true, name: true } } },
    });
    return rows.map((r) => {
      const { tenantId: _t, [DOCS[m].parentKey]: _p, ...rest } = serialize(LINE_FIELDS, r);
      return rest;
    });
  }

  /** Copy party details from the account, work out GST and the totals, and number new quotes and orders. */
  private async prepare(m: DocModule, ctx: WriteContext): Promise<void> {
    const { tx, input, existing, data } = ctx;
    const cfg = DOCS[m];
    const merged = (k: string) => (k in data ? data[k] : existing?.[k]);

    if (m === 'INVOICE' && existing && existing.status !== 'Draft') {
      const blocked = Object.keys(input).filter((k) => !ISSUED_EDITABLE.has(k));
      if (blocked.length) {
        throw AppError.conflict('INVOICE_ISSUED', `An issued invoice cannot change: ${blocked.join(', ')}`, { fields: blocked });
      }
      return;
    }
    if (existing?.number && 'entityId' in data && data.entityId !== existing.entityId) {
      throw AppError.conflict('NUMBERED_DOCUMENT', 'The issuing GSTIN cannot change after the document has a number');
    }

    const account = await tx.account.findUnique({ where: { id: merged('accountId') as string } });
    if (!account) throw AppError.notFound('Account not found');
    if (!existing || ('accountId' in data && data.accountId !== existing.accountId)) {
      const shipping = account.shippingAddress as { stateCode?: string } | null;
      const defaults: Row = {
        customerGstin: account.gstin,
        billingStateCode: account.billingStateCode,
        shippingStateCode: shipping?.stateCode ?? account.billingStateCode,
        billingAddress: account.billingAddress ?? Prisma.DbNull,
        shippingAddress: account.shippingAddress ?? account.billingAddress ?? Prisma.DbNull,
      };
      for (const [k, v] of Object.entries(defaults)) if (!(k in input)) data[k] = v;
    }

    // Lines: the ones sent, or the stored ones (header changes can change the tax mode).
    let lines: LineInput[];
    if (input.lines) {
      lines = input.lines as LineInput[];
      const products = [...new Set(lines.map((l) => l.productId).filter((p): p is string => !!p))];
      for (const p of products) {
        if (!(await this.records.isVisible('PRODUCT', p))) {
          throw AppError.badRequest('VALIDATION_FAILED', 'Unknown product on a line', [{ path: 'lines', message: 'Unknown product' }]);
        }
      }
    } else if (existing) {
      lines = (await this.lineDelegate(tx, m).findMany({ where: { [cfg.parentKey]: existing.id }, orderBy: { sortOrder: 'asc' } })).map((r) => ({
        id: r.id as string, productId: r.productId as string | null, description: r.description as string, hsnSac: r.hsnSac as string | null,
        isService: r.isService as boolean, quantity: String(r.quantity), unit: r.unit as string | null, unitPrice: String(r.unitPrice),
        discountPercent: String(r.discountPercent), taxRate: String(r.taxRate),
      }));
    } else {
      lines = [];
    }

    const entity = await tx.issuingEntity.findUnique({ where: { id: merged('entityId') as string } });
    if (!entity) throw AppError.notFound('Issuing entity not found');
    const date = ymd(merged(cfg.dateField)) ?? todayIst();
    const lutActive = !!(entity.lutNumber && entity.lutValidFrom && entity.lutValidTo
      && ymd(entity.lutValidFrom)! <= date && date <= ymd(entity.lutValidTo)!);

    const tax = determineTax({
      entityStateCode: entity.stateCode,
      customerKind: account.customerKind as 'REGULAR' | 'SEZ' | 'OVERSEAS',
      customerGstin: merged('customerGstin') as string | null,
      billingStateCode: merged('billingStateCode') as string | null,
      shippingStateCode: merged('shippingStateCode') as string | null,
      hasGoods: lines.some((l) => !l.isService),
      lutActive,
    });
    if (!tax.ok && lines.length) throw AppError.unprocessable('TAX_UNDETERMINED', TAX_ERRORS[tax.error] ?? tax.error, { reason: tax.error });

    const computed: ComputedLine[] = lines.map((l) => {
      const gross = round(new Decimal(l.quantity).times(l.unitPrice), 2);
      const taxable = gross.minus(round(percentOf(gross, l.discountPercent ?? '0'), 2));
      return { ...l, tax: computeLineTax(taxable, l.taxRate, tax.ok ? tax.taxMode : 'INTER') };
    });
    const totals = totalDocument(computed.map((c) => c.tax));
    const subTotal = sum(computed.map((l) => round(new Decimal(l.quantity).times(l.unitPrice), 2)));
    Object.assign(data, {
      placeOfSupply: tax.ok ? tax.placeOfSupply : null,
      taxMode: tax.ok ? tax.taxMode : null,
      supplyType: tax.ok ? tax.supplyType : null,
      ...(tax.ok && tax.customerGstin ? { customerGstin: tax.customerGstin } : {}),
      subTotal: D(subTotal),
      discountTotal: D(subTotal.minus(totals.taxable)),
      taxableTotal: D(totals.taxable),
      cgstTotal: D(totals.cgst),
      sgstTotal: D(totals.sgst),
      igstTotal: D(totals.igst),
      taxTotal: D(totals.totalTax),
      grandTotal: D(totals.grandTotal),
    });
    this.computed.set(input, computed);

    if (ctx.mode === 'create') {
      if (m === 'INVOICE') data.status = 'Draft';
      if (cfg.numberOnCreate) {
        const id = randomUUID();
        const alloc = await this.numbering.allocate({ entityId: entity.id, docType: cfg.docType, documentDate: date, recordId: id });
        data.id = id;
        data.number = alloc.number;
      }
    }
  }

  /** Keep line ids stable (update in place, add, remove) so the timeline shows real line changes. */
  private async writeLines(m: DocModule, tx: Tx, id: string, lines: ComputedLine[] | undefined): Promise<void> {
    if (!lines) return;
    const cfg = DOCS[m];
    const d = this.lineDelegate(tx, m);
    const current = new Set((await d.findMany({ where: { [cfg.parentKey]: id }, select: { id: true } })).map((r) => r.id as string));
    const kept = new Set<string>();
    const tenantId = RequestContext.principal().tenantId;
    for (const [i, l] of lines.entries()) {
      const data = {
        sortOrder: i, productId: l.productId ?? null, description: l.description, hsnSac: l.hsnSac ?? null,
        isService: l.isService, quantity: new Prisma.Decimal(l.quantity), unit: l.unit ?? null,
        unitPrice: new Prisma.Decimal(l.unitPrice), discountPercent: new Prisma.Decimal(l.discountPercent ?? '0'),
        taxRate: new Prisma.Decimal(l.taxRate), taxable: D(l.tax.taxable), cgst: D(l.tax.cgst), sgst: D(l.tax.sgst),
        igst: D(l.tax.igst), total: D(l.tax.total),
      };
      if (l.id && current.has(l.id) && !kept.has(l.id)) {
        await d.update({ where: { id: l.id }, data });
        kept.add(l.id);
      } else {
        await d.create({ data: { ...data, tenantId, [cfg.parentKey]: id } });
      }
    }
    const removed = [...current].filter((x) => !kept.has(x));
    if (removed.length) await d.deleteMany({ where: { id: { in: removed } } });
  }

  /** Quote → sales order or invoice; sales order → invoice. Goes through create(), so every check applies. */
  async convert(from: DocModule, id: string, to: DocModule) {
    if (from === to || from === 'INVOICE' || (from === 'SALES_ORDER' && to === 'QUOTE') || to === 'QUOTE') {
      throw AppError.badRequest('INVALID_CONVERSION', `A ${from.toLowerCase()} cannot become a ${to.toLowerCase()}`);
    }
    await this.access.assertCan(to, 'create');
    const src = await this.records.get(from, id);
    const lines = (src.lines as Row[]).map((l) => ({
      productId: (l.productId as string | null) ?? null, description: l.description, hsnSac: l.hsnSac ?? null, isService: l.isService,
      quantity: l.quantity, unit: l.unit ?? null, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRate: l.taxRate,
    }));
    const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => src[k] !== undefined && src[k] !== null).map((k) => [k, src[k]]));
    const body: Row = {
      ...pick(['subject', 'entityId', 'accountId', 'contactId', 'customerGstin', 'billingStateCode', 'shippingStateCode',
        'billingAddress', 'shippingAddress', 'terms', 'notes', 'territoryId']),
      lines,
    };
    if (to === 'SALES_ORDER') Object.assign(body, { orderDate: todayIst(), quoteId: id, ...pick(['dealId']) });
    if (to === 'INVOICE') {
      Object.assign(body, { invoiceDate: todayIst() });
      if (from === 'QUOTE') body.quoteId = id;
      else Object.assign(body, { salesOrderId: id, ...pick(['quoteId']) });
    }
    return this.records.create(to as ModuleName, body);
  }

  /** Issue a draft invoice: fix its date, allocate the gapless number in the same transaction. */
  async issue(id: string, invoiceDate?: string) {
    if (invoiceDate) {
      const current = await this.records.get('INVOICE', id);
      if (current.status === 'Draft' && current.invoiceDate !== invoiceDate) await this.records.update('INVOICE', id, { invoiceDate });
    }
    return this.db.tx(async (tx) => {
      const def = this.records.def('INVOICE');
      const row = await this.records.findVisible(def, id, 'edit');
      if (row.status !== 'Draft') throw AppError.conflict('ALREADY_ISSUED', 'This invoice has already been issued');
      await this.access.assertEntityGranted(row.entityId as string);
      const lineCount = await tx.invoiceLine.count({ where: { invoiceId: id } });
      if (!lineCount) throw AppError.unprocessable('NO_LINES', 'Add at least one line before issuing');
      if (!row.placeOfSupply) throw AppError.unprocessable('TAX_UNDETERMINED', TAX_ERRORS.MISSING_PLACE_OF_SUPPLY!);
      const alloc = await this.numbering.allocate({
        entityId: row.entityId as string, docType: 'INVOICE', documentDate: ymd(row.invoiceDate)!, recordId: id,
      });
      const { count } = await delegateOf(tx, def).updateMany({
        where: { id, version: row.version, status: 'Draft' },
        data: { status: 'Issued', number: alloc.number, issuedAt: new Date(), version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this invoice. Reload and try again');
      return this.records.get('INVOICE', id);
    });
  }
}

const ConvertBody = z.object({ to: z.enum(['SALES_ORDER', 'INVOICE']) }).strict();
const IssueBody = z.object({ invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();

@Controller()
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Post('quotes/:id/convert')
  @RequirePermission('QUOTE', 'view')
  convertQuote(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>) {
    return this.docs.convert('QUOTE', id, body.to);
  }

  @Post('sales-orders/:id/convert')
  @RequirePermission('SALES_ORDER', 'view')
  convertOrder(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>) {
    return this.docs.convert('SALES_ORDER', id, body.to);
  }

  @Post('invoices/:id/issue')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'edit')
  issue(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(IssueBody)) body: z.infer<typeof IssueBody>) {
    return this.docs.issue(id, body.invoiceDate);
  }
}
