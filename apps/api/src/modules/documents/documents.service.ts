import { randomUUID } from 'node:crypto';
import { alignLicenceFields, checkEndCustomer } from '../cloud-tenants/cloud-tenants';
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
import { ConversionMappingService, DOCUMENT_CARRIED_FIELDS } from '../../core/conversion/conversion-mapping';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { NumberingService } from '../../core/numbering/numbering.service';
import { serialize, toData, type FieldDef } from '../../core/records/fields';
import { moduleDef, type WriteContext } from '../../core/records/module-def';
import { delegateOf, RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import { RECURRING_CATEGORIES, type LineInput, type LineSnapshot } from '../defs';
import { addOnListPrice, addSeatsSnapshot, latestListPrice, ProrateError, renewalSnapshot, termOf } from '../subscriptions/pricing';
import { LicencesService, LineProblem } from '../licences/licences.service';
import { BILLING_TERMS, billLine, PRICE_FIELDS, termEndFor, wholeTermMonths, type BillingTerm, type ProrataBreakdown } from '../licences/schedule';

export type DocModule = 'QUOTE' | 'SALES_ORDER' | 'INVOICE' | 'PURCHASE_ORDER';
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
  PURCHASE_ORDER: { lines: 'purchaseOrderLine', parentKey: 'purchaseOrderId', dateField: 'poDate', docType: 'PURCHASE_ORDER', numberOnCreate: true },
};

/** Fields an issued invoice may still change: nothing that affects tax, amounts or the parties. */
const ISSUED_EDITABLE = new Set(['dueDate', 'notes', 'terms', 'customFields', 'ownerId', 'territoryId', 'dealId', 'endCustomerId', 'cloudTenantId', 'licencePublisher']);

const LINE_FIELDS: FieldDef[] = [
  ...['quantity', 'deliveredQty', 'receivedQty'].map((name): FieldDef => ({ name, label: name, type: 'quantity', section: '' })),
  ...['unitPrice', 'taxable', 'cgst', 'sgst', 'igst', 'total'].map((name): FieldDef => ({ name, label: name, type: 'currency', section: '' })),
  ...['discountPercent', 'taxRate'].map((name): FieldDef => ({ name, label: name, type: 'percent', section: '' })),
  ...['serviceStart', 'serviceEnd', 'termEnd', 'coverageStart', 'coverageEnd'].map((name): FieldDef => ({ name, label: name, type: 'date', section: '' })),
];

/** A line's coverage, checked: dates need a type, and the end is on or after the start. */
export function coverageProblem(l: { coverageType?: string | null; coverageStart?: string | null; coverageEnd?: string | null }): { field: string; message: string } | null {
  if (!l.coverageType && (l.coverageStart || l.coverageEnd)) return { field: 'coverageType', message: 'Choose what the dates cover: warranty, AMC, subscription or support' };
  if (l.coverageStart && l.coverageEnd && l.coverageEnd < l.coverageStart) return { field: 'coverageEnd', message: 'The coverage must end on or after its start' };
  return null;
}

const TAX_ERRORS: Record<string, string> = {
  INVALID_CUSTOMER_GSTIN: 'The customer GSTIN is not valid',
  MISSING_PLACE_OF_SUPPLY: 'Set the billing state (or the customer GSTIN) so the place of supply is known',
  INVALID_ENTITY_STATE: 'The issuing GSTIN has an invalid state code',
  SEZ_NEEDS_GSTIN: 'An SEZ customer needs a GSTIN',
};

export interface ComputedLine extends LineInput {
  gross: Decimal;
  tax: LineTax;
  serviceEnd?: string | null;
  prorata?: ProrataBreakdown | null;
}

/** Calendar date as YYYY-MM-DD, from a Date column or a string. */
export const ymd = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);
export const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const D = (v: Decimal) => new Prisma.Decimal(v.toFixed(2));
const asDate = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00Z`) : null);
const lineError = (i: number, field: string, message: string) =>
  AppError.badRequest('VALIDATION_FAILED', message, [{ path: `lines.${i}.${field}`, message }]);

/**
 * Quotes, sales orders, invoices and purchase orders: line items, GST (via @crm/gst), document numbers,
 * conversion between documents and issuing invoices. Recurring lines bill licences by period, pro rata
 * for add-ons. Plugs into the record engine as hooks, so every document also gets scope, field access,
 * custom fields, audit and search from the engine.
 */
@Injectable()
export class DocumentsService implements OnModuleInit {
  private readonly computed = new WeakMap<object, ComputedLine[]>();
  private readonly issueListeners: ((tx: Tx, invoiceId: string) => Promise<void>)[] = [];
  private readonly beforeIssueListeners: ((tx: Tx, invoiceId: string, input: IssueInput, number: string) => Promise<void>)[] = [];

  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
    private readonly numbering: NumberingService,
    private readonly licences: LicencesService,
    private readonly mappings: ConversionMappingService,
  ) {}

  onModuleInit(): void {
    for (const m of Object.keys(DOCS) as DocModule[]) {
      moduleDef(m)!.hooks = {
        beforeWrite: (ctx) => this.prepare(m, ctx),
        afterWrite: async (ctx) => {
          await this.writeLines(m, ctx.tx, ctx.id, this.computed.get(ctx.input));
        },
        detail: async (tx, row) => ({ lines: await this.lines(m, tx, row.id as string) }),
        beforeDelete: async (tx, row) => {
          if (m === 'INVOICE' && row.status !== 'Draft') {
            throw AppError.conflict('INVOICE_ISSUED', 'An issued invoice cannot be deleted; raise a credit note instead');
          }
          if (m === 'PURCHASE_ORDER' && (await tx.goodsReceipt.count({ where: { purchaseOrderId: row.id as string } }))) {
            throw AppError.conflict('GOODS_RECEIVED', 'Goods were received against this purchase order; cancel it instead');
          }
          if (m === 'SALES_ORDER' && (await tx.delivery.count({ where: { salesOrderId: row.id as string } }))) {
            throw AppError.conflict('GOODS_DELIVERED', 'Goods were delivered against this order; cancel it instead');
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
      include: {
        product: { select: { id: true, name: true, category: true, trackInventory: true, trackSerial: true, billingType: true, warrantyMonths: true, licencePublisher: true, priceMonthly: true, priceQuarterly: true, priceHalfYearly: true, priceAnnual: true } },
      },
    });
    return rows.map((r) => {
      const { tenantId: _t, [DOCS[m].parentKey]: _p, ...rest } = serialize(LINE_FIELDS, r);
      return rest;
    });
  }

  /**
   * Bill or ship to the end customer: there must be one, and choosing it (or another end customer) copies that
   * company's address, and for billing its GSTIN and state, unless the change brought its own.
   */
  private async fillFromEndCustomer(ctx: WriteContext, merged: (k: string) => unknown) {
    const { tx, input, existing, data } = ctx;
    const billTo = (merged('billTo') as string | null) ?? 'Account';
    const shipTo = (merged('shipTo') as string | null) ?? 'Account';
    const endId = merged('endCustomerId') as string | null;
    if (!endId) {
      const bad = (['billTo', 'shipTo'] as const).filter((k) => (k === 'billTo' ? billTo : shipTo) === 'End customer');
      if (bad.length) throw AppError.badRequest('VALIDATION_FAILED', 'Choose the end customer first', bad.map((path) => ({ path, message: 'There is no end customer on this document' })));
      return;
    }
    const changed = (k: string) => (k in data && data[k] !== existing?.[k]) || ('endCustomerId' in data && data.endCustomerId !== existing?.endCustomerId);
    const bill = billTo === 'End customer' && changed('billTo');
    const ship = shipTo === 'End customer' && changed('shipTo');
    if (!bill && !ship) return;
    const ec = await tx.account.findUnique({ where: { id: endId }, select: { gstin: true, billingStateCode: true, billingAddress: true, shippingAddress: true } });
    if (!ec) return;
    if (bill) {
      if (input.billingAddress == null) data.billingAddress = ec.billingAddress ?? Prisma.DbNull;
      if (input.billingStateCode == null) data.billingStateCode = ec.billingStateCode ?? (ec.billingAddress as { stateCode?: string } | null)?.stateCode ?? null;
      if (input.customerGstin == null) data.customerGstin = ec.gstin;
    }
    if (ship) {
      const to = (ec.shippingAddress ?? ec.billingAddress) as { stateCode?: string } | null;
      if (input.shippingAddress == null) data.shippingAddress = (to as Prisma.InputJsonValue | null) ?? Prisma.DbNull;
      if (input.shippingStateCode == null) data.shippingStateCode = to?.stateCode ?? ec.billingStateCode;
    }
  }

  /** Copy party details, work out GST and the totals, and number new quotes, orders and purchase orders. */
  private async prepare(m: DocModule, ctx: WriteContext, opts: { dryRun?: boolean } = {}): Promise<void> {
    const { tx, input, existing, data } = ctx;
    const cfg = DOCS[m];
    const merged = (k: string) => (k in data ? data[k] : existing?.[k]);
    if (m !== 'PURCHASE_ORDER') {
      alignLicenceFields(data, merged, !existing);
      await checkEndCustomer(tx, merged, (k) => k in data);
    }

    if (m === 'INVOICE' && existing && existing.status !== 'Draft') {
      const blocked = Object.keys(input).filter((k) => !ISSUED_EDITABLE.has(k));
      if (blocked.length) {
        throw AppError.conflict('INVOICE_ISSUED', `An issued invoice cannot change: ${blocked.join(', ')}`, { fields: blocked });
      }
      return;
    }
    if (m === 'INVOICE' && existing && 'invoiceType' in input && input.invoiceType !== existing.invoiceType) {
      throw AppError.conflict('INVOICE_TYPE_FIXED', 'An invoice stays a proforma or a tax invoice: convert the proforma to make a tax invoice', { fields: ['invoiceType'] });
    }
    if (existing?.number && 'entityId' in data && data.entityId !== existing.entityId) {
      throw AppError.conflict('NUMBERED_DOCUMENT', 'The issuing GSTIN cannot change after the document has a number');
    }
    if (existing && input.lines) await this.assertLinesEditable(m, tx, existing);
    if (m === 'PURCHASE_ORDER' && typeof input.status === 'string' && ['Partially received', 'Received'].includes(input.status)) {
      throw AppError.badRequest('VALIDATION_FAILED', 'Receive goods to mark a purchase order received', [{ path: 'status', message: 'Set by goods receipts' }]);
    }
    if (m === 'SALES_ORDER' && input.status === 'Delivered' && existing && existing.status !== 'Delivered') {
      // Delivered means the goods went out: that happens through a delivery (with its serial numbers), which sets the status.
      const open = await tx.salesOrderLine.findMany({ where: { salesOrderId: existing.id as string, isService: false, productId: { not: null } }, select: { quantity: true, deliveredQty: true } });
      if (open.some((l) => new Decimal(l.deliveredQty.toString()).lessThan(l.quantity.toString()))) {
        throw AppError.conflict('DELIVER_GOODS', 'Deliver the goods to mark this order delivered: the delivery takes them out of stock with their serial numbers');
      }
    }
    // A sales order or quote picked on an order or invoice brings its deal (and contact) when those are empty.
    if ((m === 'SALES_ORDER' || m === 'INVOICE') && (!merged('dealId') || !merged('contactId'))) {
      const from = typeof data.salesOrderId === 'string' && data.salesOrderId
        ? await tx.salesOrder.findUnique({ where: { id: data.salesOrderId }, select: { dealId: true, contactId: true } })
        : typeof data.quoteId === 'string' && data.quoteId
          ? await tx.quote.findUnique({ where: { id: data.quoteId }, select: { dealId: true, contactId: true } })
          : null;
      if (from?.dealId && !merged('dealId') && !('dealId' in input)) data.dealId = from.dealId;
      if (from?.contactId && !merged('contactId') && !('contactId' in input)) data.contactId = from.contactId;
    }

    // Parties: the customer (account) for sales documents, the vendor for purchase orders.
    const entity = await tx.issuingEntity.findUnique({ where: { id: merged('entityId') as string } });
    if (!entity) throw AppError.notFound('Issuing entity not found');
    const date = ymd(merged(cfg.dateField)) ?? todayIst();
    let taxInput: Parameters<typeof determineTax>[0];
    if (m === 'PURCHASE_ORDER') {
      const vendor = await tx.vendor.findUnique({ where: { id: merged('vendorId') as string } });
      if (!vendor) throw AppError.notFound('Vendor not found');
      if (!existing || ('vendorId' in data && data.vendorId !== existing.vendorId)) {
        if (!('vendorGstin' in input)) data.vendorGstin = vendor.gstin;
        if (!('vendorStateCode' in input)) data.vendorStateCode = vendor.billingStateCode ?? vendor.gstin?.slice(0, 2) ?? null;
      }
      if (!existing && !input.warehouseId) {
        const wh = await tx.warehouse.findFirst({ where: { isDefault: true, isActive: true } });
        if (wh) data.warehouseId = wh.id;
      }
      const vendorState = (merged('vendorStateCode') as string | null) ?? (merged('vendorGstin') as string | null)?.slice(0, 2) ?? null;
      // Purchase: the supplier is in the vendor's state, the place of supply is ours.
      taxInput = {
        entityStateCode: vendorState ?? '', customerKind: 'REGULAR', customerGstin: entity.gstin,
        billingStateCode: entity.stateCode, shippingStateCode: entity.stateCode, hasGoods: false, lutActive: false,
      };
    } else {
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
        for (const [k, v] of Object.entries(defaults)) if (input[k] == null) data[k] = v;
      }
      await this.fillFromEndCustomer(ctx, merged);
      const lutActive = !!(entity.lutNumber && entity.lutValidFrom && entity.lutValidTo
        && ymd(entity.lutValidFrom)! <= date && date <= ymd(entity.lutValidTo)!);
      taxInput = {
        entityStateCode: entity.stateCode,
        customerKind: account.customerKind as 'REGULAR' | 'SEZ' | 'OVERSEAS',
        customerGstin: merged('customerGstin') as string | null,
        billingStateCode: merged('billingStateCode') as string | null,
        shippingStateCode: merged('shippingStateCode') as string | null,
        hasGoods: false,
        lutActive,
      };
    }

    // Category: licences and AMC run on one subscription period, which every new recurring line follows.
    let period: { start: string; end: string } | null = null;
    const category = m === 'PURCHASE_ORDER' ? null : (merged('category') as string | null | undefined);
    if (category && RECURRING_CATEGORIES.includes(category)) {
      const start = ymd(merged('subscriptionStart')) ?? date;
      const end = ymd(merged('subscriptionEnd')) ?? termEndFor(start, 12);
      if (end <= start) {
        throw AppError.badRequest('VALIDATION_FAILED', 'The subscription must end after it starts', [{ path: 'subscriptionEnd', message: 'Must be after the subscription start' }]);
      }
      period = { start, end };
      data.subscriptionStart = asDate(start);
      data.subscriptionEnd = asDate(end);
    } else if (category) {
      data.subscriptionStart = null;
      data.subscriptionEnd = null;
    }
    if (existing && !input.lines && period
      && (period.start !== ymd(existing.subscriptionStart) || period.end !== ymd(existing.subscriptionEnd))) {
      await this.assertLinesEditable(m, tx, existing);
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
        ...(m === 'PURCHASE_ORDER' ? { salesOrderLineId: r.salesOrderLineId as string | null } : {
          ...(m === 'QUOTE' ? {} : { parentLineId: r.parentLineId as string | null }), billingTerm: r.billingTerm as LineInput['billingTerm'], serviceStart: ymd(r.serviceStart), termEnd: ymd(r.termEnd),
          subscriptionId: r.subscriptionId as string | null, subscriptionAction: r.subscriptionAction as LineInput['subscriptionAction'],
          snapshot: (r.snapshot as LineSnapshot | null) ?? null,
          ...(m === 'INVOICE' ? {
            orderLineId: r.orderLineId as string | null, coverageType: r.coverageType as LineInput['coverageType'],
            coverageStart: ymd(r.coverageStart), coverageEnd: ymd(r.coverageEnd),
          } : {}),
        }),
      }));
    } else {
      lines = [];
    }

    taxInput.hasGoods = lines.some((l) => !l.isService);
    if (m === 'INVOICE' && input.lines) await this.assertOrderLines(tx, lines, (merged('salesOrderId') as string | null) ?? null, (existing?.id as string | undefined) ?? null);
    if (m === 'PURCHASE_ORDER' && lines.some((l) => l.salesOrderLineId)) {
      // A line buys for its own purchase order's sales order only.
      const soId = merged('salesOrderId') as string | null | undefined;
      const ids = soId ? new Set((await tx.salesOrderLine.findMany({ where: { salesOrderId: soId }, select: { id: true } })).map((r) => r.id)) : new Set<string>();
      for (const [i, l] of lines.entries()) {
        if (l.salesOrderLineId && !ids.has(l.salesOrderLineId)) throw lineError(i, 'salesOrderLineId', 'Not a line of this purchase order’s sales order');
      }
    }
    if (m === 'PURCHASE_ORDER' && !taxInput.entityStateCode && lines.length) {
      throw AppError.unprocessable('TAX_UNDETERMINED', 'Set the vendor state or GSTIN so GST can be worked out');
    }
    const tax = determineTax(taxInput);
    if (!tax.ok && lines.length) throw AppError.unprocessable('TAX_UNDETERMINED', TAX_ERRORS[tax.error] ?? tax.error, { reason: tax.error });
    const taxMode = tax.ok ? tax.taxMode : 'INTER';

    const priced = await this.priceLines(m, tx, lines, date, m === 'PURCHASE_ORDER' ? null : (merged('accountId') as string), period);
    const computed: ComputedLine[] = priced.map((l) => {
      const taxable = l.gross.minus(round(percentOf(l.gross, l.discountPercent ?? '0'), 2));
      return { ...l, tax: computeLineTax(taxable, l.taxRate, taxMode) };
    });
    const totals = totalDocument(computed.map((c) => c.tax));
    const subTotal = sum(computed.map((l) => l.gross));
    Object.assign(data, {
      placeOfSupply: tax.ok ? tax.placeOfSupply : null,
      taxMode: tax.ok ? tax.taxMode : null,
      supplyType: tax.ok ? tax.supplyType : null,
      ...(m !== 'PURCHASE_ORDER' && tax.ok && tax.customerGstin ? { customerGstin: tax.customerGstin } : {}),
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
      if (cfg.numberOnCreate && !opts.dryRun) {
        const id = randomUUID();
        const alloc = await this.numbering.allocate({ entityId: entity.id, docType: cfg.docType, documentDate: date, recordId: id });
        data.id = id;
        data.number = alloc.number;
      }
    }
  }

  /** Lines that stock or licences already depend on stay as they are. */
  private async assertLinesEditable(m: DocModule, tx: Tx, existing: Row): Promise<void> {
    const id = existing.id as string;
    if (m === 'PURCHASE_ORDER' && (await tx.goodsReceipt.count({ where: { purchaseOrderId: id } }))) {
      throw AppError.conflict('LINES_LOCKED', 'Goods were received against this purchase order, so its lines cannot change');
    }
    if (m === 'SALES_ORDER') {
      if (await tx.delivery.count({ where: { salesOrderId: id } })) {
        throw AppError.conflict('LINES_LOCKED', 'Goods were delivered against this order, so its lines cannot change');
      }
      if (await tx.salesOrderLine.count({ where: { parentLine: { salesOrderId: id }, salesOrder: { deletedAt: null, status: { not: 'Cancelled' } } } })) {
        throw AppError.conflict('LINES_LOCKED', 'Licences were added to this order, so its lines cannot change');
      }
    }
  }

  /**
   * Pre-discount amount per line. One-time lines: quantity × price. New licences: one full billing period,
   * term from the document's subscription period, else defaulted from the product. Add-on lines (parentLineId): the original line's price, pro rata from the
   * add-on date to the end of that line's billing period, ending on the same date.
   */
  private async priceLines(m: DocModule, tx: Tx, lines: LineInput[], date: string, accountId: string | null, period: { start: string; end: string } | null = null) {
    const productIds = [...new Set(lines.map((l) => l.productId).filter((p): p is string => !!p))];
    const products = new Map((await tx.product.findMany({ where: { id: { in: productIds } } })).map((p) => [p.id, p]));
    const out: (LineInput & { gross: Decimal; serviceEnd?: string | null; prorata?: ProrataBreakdown | null })[] = [];

    for (const [i, l] of lines.entries()) {
      const plain = () => round(new Decimal(l.quantity).times(l.unitPrice), 2);
      if (m === 'PURCHASE_ORDER') {
        if (l.parentLineId || l.serviceStart || l.termEnd || l.subscriptionId || l.snapshot) throw lineError(i, 'serviceStart', 'Purchase order lines cannot bill licences');
        out.push({ ...l, gross: plain() });
        continue;
      }
      if (l.orderLineId && m !== 'INVOICE') throw lineError(i, 'orderLineId', 'Only invoice lines point at an order line');
      if (l.salesOrderLineId) throw lineError(i, 'salesOrderLineId', 'Only purchase order lines buy for an order line');
      if (l.subscriptionId || l.subscriptionAction) {
        out.push(await this.priceSubscriptionLine(tx, i, l, date, accountId));
        continue;
      }
      if (l.snapshot?.kind === 'CO_TERM') {
        // A new product sold to end with another subscription: the price for the days left, frozen at sale.
        const s = l.snapshot;
        out.push({
          ...l, billingTerm: termOf(s.billingCycle), unitPrice: s.unitPrice, serviceStart: s.effectiveDate, serviceEnd: s.periodEnd, termEnd: s.endDate,
          prorata: null, gross: round(new Decimal(l.quantity).times(s.unitPrice), 2),
        });
        continue;
      }
      if (l.snapshot) throw lineError(i, 'snapshot', 'This kind of line needs a subscription');
      if (l.parentLineId) {
        if (m === 'QUOTE') throw lineError(i, 'parentLineId', 'Add licences on a sales order, not a quote');
        try {
          const p = await this.licences.priceAddOn(tx, { parentLineId: l.parentLineId, quantity: l.quantity, serviceStart: l.serviceStart, isNew: !l.id }, date, accountId);
          out.push({ ...l, ...p });
        } catch (e) {
          if (e instanceof LineProblem) throw lineError(i, e.field, e.message);
          throw e;
        }
        continue;
      }
      const product = l.productId ? products.get(l.productId) : undefined;
      if (product?.billingType === 'Recurring') {
        // The line's billing term sets the billing period; the unit price is per user per that period
        // (the price book's monthly rate × the months in it, filled in by the form and editable).
        const term: BillingTerm = l.billingTerm ?? ((BILLING_TERMS as readonly string[]).includes(product.billingFrequency ?? '') ? product.billingFrequency as BillingTerm : 'Annual');
        if (!l.id && product[PRICE_FIELDS[term]] == null) throw lineError(i, 'billingTerm', `${product.name} has no ${term.toLowerCase()} price in its price book`);
        const start = period?.start ?? l.serviceStart ?? date;
        const months = product.termMonths ?? 12;
        const termEnd = period?.end ?? l.termEnd ?? termEndFor(start, wholeTermMonths(months, term));
        if (termEnd <= start) throw lineError(i, 'termEnd', 'The subscription must end after it starts');
        const b = billLine({ termStart: start, termEnd, billingFrequency: term }, start, l.unitPrice, l.quantity)!;
        out.push({ ...l, billingTerm: term, serviceStart: start, serviceEnd: b.periodEnd, termEnd, prorata: null, gross: plain() });
        continue;
      }
      out.push({ ...l, billingTerm: null, serviceStart: null, termEnd: null, gross: plain() });
    }
    for (const [i, l] of out.entries()) {
      if (m !== 'INVOICE') {
        if (l.coverageType || l.coverageStart || l.coverageEnd) throw lineError(i, 'coverageType', 'Warranty and coverage dates go on the invoice');
        continue;
      }
      // A licence or AMC line covers its subscription term unless the line says otherwise.
      if (!l.coverageType && l.billingTerm && l.serviceStart && l.termEnd) {
        const category = l.productId ? products.get(l.productId)?.category : undefined;
        Object.assign(l, { coverageType: category === 'AMC' ? 'AMC' : 'Subscription', coverageStart: l.serviceStart, coverageEnd: l.termEnd });
      }
      const problem = coverageProblem(l);
      if (problem) throw lineError(i, problem.field, problem.message);
    }
    return out;
  }

  /**
   * A line that adds users to a customer subscription (ADD_SEATS) or renews it (RENEWAL). The price comes from the
   * subscription, frozen in the line's snapshot: a line converted from a quote keeps its snapshot, a new line is
   * priced now. Added users are charged the contracted rate per user for the days left in the period; renewals the
   * price book's full price.
   */
  private async priceSubscriptionLine(tx: Tx, i: number, l: LineInput, date: string, accountId: string | null) {
    if (!l.subscriptionId || !l.subscriptionAction) throw lineError(i, 'subscriptionId', 'Choose the subscription and whether the line adds users or renews it');
    if (l.parentLineId) throw lineError(i, 'parentLineId', 'A line adds licences to an order line or to a subscription, not both');
    const sub = await tx.subscription.findUnique({ where: { id: l.subscriptionId } });
    if (!sub) throw lineError(i, 'subscriptionId', 'Unknown subscription');
    if (sub.accountId !== accountId) throw lineError(i, 'subscriptionId', 'That subscription belongs to another account');
    if (!/^\d+(\.0+)?$/.test(l.quantity)) throw lineError(i, 'quantity', 'Use a whole number of users');
    const kind = l.subscriptionAction;
    let snap = l.snapshot && l.snapshot.kind === kind ? l.snapshot : null;
    if (!snap) {
      if (sub.status !== 'ACTIVE') throw lineError(i, 'subscriptionId', 'That subscription is not active');
      try {
        if (kind === 'ADD_SEATS') {
          const { listPrice, priceSource } = await addOnListPrice(tx, sub);
          snap = addSeatsSnapshot(sub, l.serviceStart ?? date, listPrice, priceSource);
        } else snap = { ...renewalSnapshot(sub, await latestListPrice(tx, sub)), priceSource: 'PRICE_BOOK' };
      } catch (e) {
        if (e instanceof ProrateError) throw lineError(i, 'serviceStart', e.message);
        throw e;
      }
    }
    // Added users always take the co-terminous price; a renewal price can be changed on the line.
    const unitPrice = kind === 'ADD_SEATS' ? snap.unitPrice : l.unitPrice;
    return {
      ...l, productId: l.productId ?? sub.productId, billingTerm: termOf(snap.billingCycle), unitPrice,
      serviceStart: snap.effectiveDate, serviceEnd: snap.periodEnd, termEnd: snap.endDate, snapshot: snap, prorata: null,
      gross: round(new Decimal(l.quantity).times(unitPrice), 2),
    };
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
      const data: Row = {
        sortOrder: i, productId: l.productId ?? null, description: l.description, hsnSac: l.hsnSac ?? null,
        isService: l.isService, quantity: new Prisma.Decimal(l.quantity), unit: l.unit ?? null,
        unitPrice: new Prisma.Decimal(l.unitPrice), discountPercent: new Prisma.Decimal(l.discountPercent ?? '0'),
        taxRate: new Prisma.Decimal(l.taxRate), taxable: D(l.tax.taxable), cgst: D(l.tax.cgst), sgst: D(l.tax.sgst),
        igst: D(l.tax.igst), total: D(l.tax.total),
      };
      if (m === 'PURCHASE_ORDER') data.salesOrderLineId = l.salesOrderLineId ?? null;
      else {
        Object.assign(data, {
          ...(m === 'QUOTE' ? {} : { parentLineId: l.parentLineId ?? null }), billingTerm: l.billingTerm ?? null, serviceStart: asDate(l.serviceStart), serviceEnd: asDate(l.serviceEnd),
          termEnd: asDate(l.termEnd), prorata: l.prorata ? (l.prorata as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          subscriptionId: l.subscriptionId ?? null, subscriptionAction: l.subscriptionAction ?? null,
          snapshot: l.snapshot ? (l.snapshot as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          ...(m === 'INVOICE' ? {
            orderLineId: l.orderLineId ?? null, coverageType: l.coverageType ?? null, coverageStart: asDate(l.coverageStart), coverageEnd: asDate(l.coverageEnd),
          } : {}),
        });
      }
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

  /** Run something in the same transaction as every invoice issue (e.g. applying licences to subscriptions). */
  /** Runs while an invoice is being issued, before it is locked (its lines can still be written), with the issue request. */
  onBeforeIssue(listener: (tx: Tx, invoiceId: string, input: IssueInput, number: string) => Promise<void>): void {
    this.beforeIssueListeners.push(listener);
  }

  onIssue(listener: (tx: Tx, invoiceId: string) => Promise<void>): void {
    this.issueListeners.push(listener);
  }

  /** Price a document without saving it: lines, GST and totals exactly as create() would work them out. */
  async dryRun(m: DocModule, input: Row): Promise<{ data: Row; lines: ComputedLine[] }> {
    return this.db.tx(async (tx) => {
      const ctx: WriteContext = { tx, mode: 'create', input, existing: null, data: { ...toData(this.records.def(m).fields, input) } };
      await this.prepare(m, ctx, { dryRun: true });
      return { data: ctx.data, lines: this.computed.get(input) ?? [] };
    });
  }

  /** Quote → sales order or invoice; sales order → invoice. Goes through create(), so every check applies. */
  async convert(from: DocModule, id: string, to: DocModule, opts: { proforma?: boolean } = {}) {
    if (from === 'INVOICE' && to === 'INVOICE') return this.convertProforma(id);
    if (from === to || from === 'INVOICE' || from === 'PURCHASE_ORDER' || to === 'QUOTE' || to === 'PURCHASE_ORDER') {
      throw AppError.badRequest('INVALID_CONVERSION', `A ${from.toLowerCase()} cannot become a ${to.toLowerCase()}`);
    }
    await this.access.assertCan(to, 'create');
    const src = await this.records.get(from, id);
    // An order billed in parts: the invoice takes what is not on tax invoices yet.
    let sourceLines = src.lines as Row[];
    if (from === 'SALES_ORDER' && to === 'INVOICE') {
      const billed = await this.db.tx((tx) => tx.invoiceLine.groupBy({
        by: ['orderLineId'],
        where: { orderLineId: { in: sourceLines.map((l) => l.id as string) }, invoice: { invoiceType: 'Tax invoice', status: { not: 'Cancelled' }, deletedAt: null } },
        _sum: { quantity: true },
      }));
      const done = new Map(billed.map((b) => [b.orderLineId!, new Decimal(String(b._sum.quantity ?? 0))]));
      sourceLines = sourceLines
        .map((l) => ({ ...l, quantity: new Decimal(String(l.quantity)).minus(done.get(l.id as string) ?? 0).toString() }))
        .filter((l) => new Decimal(l.quantity).greaterThan(0));
      if (!sourceLines.length) throw AppError.conflict('ORDER_BILLED', 'Everything on this order is already on tax invoices');
    }
    const lines = sourceLines.map((l) => ({
      productId: (l.productId as string | null) ?? null, description: l.description, hsnSac: l.hsnSac ?? null, isService: l.isService,
      quantity: l.quantity, unit: l.unit ?? null, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRate: l.taxRate,
      ...(l.parentLineId ? { parentLineId: l.parentLineId } : {}), billingTerm: l.billingTerm ?? null, serviceStart: l.serviceStart ?? null, termEnd: l.termEnd ?? null,
      ...(l.subscriptionId ? { subscriptionId: l.subscriptionId, subscriptionAction: l.subscriptionAction } : {}),
      ...(l.snapshot ? { snapshot: l.snapshot } : {}),
      ...(to === 'INVOICE' ? { orderLineId: from === 'SALES_ORDER' ? l.id : (l.orderLineId ?? null) } : {}),
    }));
    const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => src[k] !== undefined && src[k] !== null).map((k) => [k, src[k]]));
    // Header fields and lines go across as they are (SYSTEM_COPIES); the conversion mapping only fills custom fields,
    // so pricing, billing terms, service dates and prorata are always the app's.
    const custom = await this.mappings.apply(from, to, src);
    const body: Row = {
      ...pick([...DOCUMENT_CARRIED_FIELDS]),
      lines,
      ...(Object.keys(custom).length ? { customFields: custom } : {}),
    };
    if (to === 'SALES_ORDER') Object.assign(body, { orderDate: todayIst(), quoteId: id, ...pick(['dealId']) });
    if (to === 'INVOICE') {
      Object.assign(body, { invoiceDate: todayIst(), ...pick(['dealId']) });
      if (from === 'QUOTE') body.quoteId = id;
      else Object.assign(body, { salesOrderId: id, ...pick(['quoteId']) });
      body.invoiceType = opts.proforma ? 'Proforma' : 'Tax invoice';
    }
    return this.records.create(to as ModuleName, body, { ownerFrom: src.ownerId as string | null });
  }

  /**
   * A tax invoice from a sent proforma: the same lines, prices and order links, dated today. The proforma becomes
   * Converted; one proforma makes one tax invoice (cancel that one to convert again).
   */
  private async convertProforma(id: string) {
    await this.access.assertCan('INVOICE', 'create');
    const src = await this.records.get('INVOICE', id);
    if (src.invoiceType !== 'Proforma') throw AppError.badRequest('INVALID_CONVERSION', 'Only a proforma becomes a tax invoice');
    if (src.status === 'Draft') throw AppError.conflict('PROFORMA_NOT_SENT', 'Finalise the proforma first: it gets its proforma number then');
    if (src.status !== 'Sent') throw AppError.conflict('PROFORMA_CLOSED', src.status === 'Converted' ? 'This proforma has already been converted to a tax invoice' : 'This proforma is cancelled');
    const lines = (src.lines as Row[]).map((l) => ({
      productId: (l.productId as string | null) ?? null, description: l.description, hsnSac: l.hsnSac ?? null, isService: l.isService,
      quantity: l.quantity, unit: l.unit ?? null, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRate: l.taxRate,
      ...(l.parentLineId ? { parentLineId: l.parentLineId } : {}), billingTerm: l.billingTerm ?? null, serviceStart: l.serviceStart ?? null, termEnd: l.termEnd ?? null,
      ...(l.subscriptionId ? { subscriptionId: l.subscriptionId, subscriptionAction: l.subscriptionAction } : {}),
      ...(l.snapshot ? { snapshot: l.snapshot } : {}),
      orderLineId: (l.orderLineId as string | null) ?? null,
      ...(l.coverageType ? { coverageType: l.coverageType, coverageStart: l.coverageStart ?? null, coverageEnd: l.coverageEnd ?? null } : {}),
    }));
    const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => src[k] !== undefined && src[k] !== null).map((k) => [k, src[k]]));
    const custom = await this.mappings.apply('INVOICE', 'INVOICE', src);
    const created = await this.records.create('INVOICE', {
      ...pick([...DOCUMENT_CARRIED_FIELDS, 'dealId', 'quoteId', 'salesOrderId', 'dueDate']),
      invoiceType: 'Tax invoice', invoiceDate: todayIst(), lines,
      ...(Object.keys(src.customFields ?? {}).length ? { customFields: { ...(src.customFields as Row), ...custom } } : {}),
    }, { ownerFrom: src.ownerId as string | null });
    await this.db.tx(async (tx) => {
      await tx.invoice.update({ where: { id: created.id as string }, data: { proformaId: id } });
      const { count } = await tx.invoice.updateMany({ where: { id, status: 'Sent' }, data: { status: 'Converted', version: { increment: 1 } } });
      if (!count) throw AppError.conflict('PROFORMA_CLOSED', 'Someone converted or cancelled this proforma meanwhile');
    });
    return this.records.get('INVOICE', created.id as string);
  }

  /**
   * Invoice lines that bill a sales order line keep that line's product, description, price, discount and tax; only
   * the quantity can go down (part billing), up to what is not on other tax invoices yet. An invoice for an order has
   * order lines only: anything new goes on the order first.
   */
  private async assertOrderLines(tx: Tx, lines: LineInput[], salesOrderId: string | null, invoiceId: string | null) {
    const ids = [...new Set(lines.map((l) => l.orderLineId).filter((x): x is string => !!x))];
    if (!salesOrderId && !ids.length) return;
    const order = new Map((await tx.salesOrderLine.findMany({ where: { id: { in: ids } } })).map((r) => [r.id, r]));
    const billed = ids.length ? await tx.invoiceLine.groupBy({
      by: ['orderLineId'],
      where: {
        orderLineId: { in: ids },
        invoice: { invoiceType: 'Tax invoice', status: { not: 'Cancelled' }, deletedAt: null, ...(invoiceId ? { id: { not: invoiceId } } : {}) },
      },
      _sum: { quantity: true },
    }) : [];
    const billedBy = new Map(billed.map((b) => [b.orderLineId!, new Decimal(String(b._sum.quantity ?? 0))]));
    const asked = new Map<string, Decimal>();
    const same = (a: unknown, b: unknown) => (a == null || a === '' ? null : String(a)) === (b == null || b === '' ? null : String(b));
    const sameNum = (a: unknown, b: unknown) => new Decimal(String(a ?? 0)).equals(String(b ?? 0));
    for (const [i, l] of lines.entries()) {
      if (!l.orderLineId) {
        if (salesOrderId) throw lineError(i, 'orderLineId', 'This invoice bills a sales order: add the line to the order first');
        continue;
      }
      const o = order.get(l.orderLineId);
      if (!o || (salesOrderId && o.salesOrderId !== salesOrderId)) throw lineError(i, 'orderLineId', 'Not a line of this invoice’s sales order');
      const label = o.description;
      if (!same(l.productId, o.productId) || !same(l.description, o.description) || !same(l.hsnSac, o.hsnSac) || l.isService !== o.isService) {
        throw lineError(i, 'description', `${label}: the product and description come from the sales order`);
      }
      if (!sameNum(l.unitPrice, o.unitPrice) || !sameNum(l.discountPercent, o.discountPercent) || !sameNum(l.taxRate, o.taxRate)) {
        throw lineError(i, 'unitPrice', `${label}: the price, discount and GST rate come from the sales order. Change the order to change them`);
      }
      if (!same(l.billingTerm, o.billingTerm) || !same(l.serviceStart, ymd(o.serviceStart)) || !same(l.termEnd, ymd(o.termEnd))) {
        throw lineError(i, 'billingTerm', `${label}: the billing term and service dates come from the sales order`);
      }
      const total = (asked.get(l.orderLineId) ?? new Decimal(0)).plus(l.quantity);
      asked.set(l.orderLineId, total);
      const left = new Decimal(o.quantity.toString()).minus(billedBy.get(l.orderLineId) ?? 0);
      if (total.greaterThan(left)) {
        throw lineError(i, 'quantity', left.lessThanOrEqualTo(0) ? `${label}: already billed in full on other tax invoices` : `${label}: only ${left.toString()} left to bill`);
      }
    }
  }

  /**
   * Back-to-back purchase: a purchase order for the goods and licences on a sales order, at each
   * product's purchase price. The vendor defaults to the first line's preferred vendor.
   */
  async purchaseOrderFor(salesOrderId: string, vendorId?: string, lineIds?: string[]) {
    await this.access.assertCan('PURCHASE_ORDER', 'create');
    const so = await this.records.get('SALES_ORDER', salesOrderId);
    const all = (so.lines as Row[]).filter((l) => !lineIds?.length || lineIds.includes(l.id as string));
    if (!all.length) throw AppError.unprocessable('NO_LINES', 'Choose at least one line to buy');
    const products = new Map((await this.db.tx((tx) => tx.product.findMany({
      where: { id: { in: all.map((l) => l.productId as string).filter(Boolean) } },
    }))).map((p) => [p.id, p]));
    const vendor = vendorId ?? all.map((l) => products.get(l.productId as string)?.preferredVendorId).find(Boolean);
    if (!vendor) {
      throw AppError.badRequest('VALIDATION_FAILED', 'Choose a vendor: no product on these lines has a preferred vendor', [{ path: 'vendorId', message: 'Choose a vendor' }]);
    }
    return this.records.create('PURCHASE_ORDER', {
      subject: `For ${String(so.number ?? so.subject)}`,
      entityId: so.entityId, vendorId: vendor, salesOrderId, poDate: todayIst(),
      lines: all.map((l) => {
        const p = products.get(l.productId as string);
        return {
          productId: l.productId ?? null, description: l.description, hsnSac: l.hsnSac ?? null, isService: l.isService,
          quantity: l.quantity, unit: l.unit ?? null, unitPrice: p?.purchasePrice?.toFixed(2) ?? '0.00', discountPercent: '0',
          taxRate: l.taxRate, salesOrderLineId: l.id,
        };
      }),
    }, { ownerFrom: so.ownerId as string | null });
  }

  /** Issue a draft invoice: fix its date, allocate the gapless number in the same transaction. */
  async issue(id: string, input: IssueInput = {}) {
    const invoiceDate = input.invoiceDate;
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
      if (row.invoiceType === 'Proforma') {
        const pi = await this.numbering.allocate({ entityId: row.entityId as string, docType: 'PROFORMA_INVOICE', documentDate: ymd(row.invoiceDate)!, recordId: id });
        const { count } = await delegateOf(tx, def).updateMany({
          where: { id, version: row.version, status: 'Draft' },
          data: { status: 'Sent', number: pi.number, issuedAt: new Date(), version: { increment: 1 } },
        });
        if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this proforma. Reload and try again');
        return this.records.get('INVOICE', id);
      }
      const alloc = await this.numbering.allocate({
        entityId: row.entityId as string, docType: 'INVOICE', documentDate: ymd(row.invoiceDate)!, recordId: id,
      });
      for (const listener of this.beforeIssueListeners) await listener(tx, id, input, alloc.number);
      const { count } = await delegateOf(tx, def).updateMany({
        where: { id, version: row.version, status: 'Draft' },
        data: { status: 'Issued', number: alloc.number, issuedAt: new Date(), version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this invoice. Reload and try again');
      for (const listener of this.issueListeners) await listener(tx, id);
      return this.records.get('INVOICE', id);
    });
  }
}

/** to PROFORMA makes a proforma invoice; an invoice converts only from a proforma, to INVOICE. */
const ConvertBody = z.object({ to: z.enum(['SALES_ORDER', 'INVOICE', 'PROFORMA']) }).strict();
const target = (to: z.infer<typeof ConvertBody>['to']) => (to === 'PROFORMA' ? { to: 'INVOICE' as const, proforma: true } : { to, proforma: false });
const IssueBody = z.object({
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Stock out on invoice: the warehouse the goods leave from, and the serial numbers per invoice line. */
  warehouseId: zUuid.optional(),
  lines: z.array(z.object({ lineId: zUuid, serials: z.array(z.string().trim().min(1).max(100)).max(5000).optional() }).strict()).max(500).optional(),
}).strict();
export type IssueInput = z.infer<typeof IssueBody>;
const PurchaseBody = z.object({ vendorId: zUuid.optional(), lineIds: z.array(zUuid).max(200).optional() }).strict();

@Controller()
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Post('quotes/:id/convert')
  @RequirePermission('QUOTE', 'view')
  convertQuote(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>) {
    const t = target(body.to);
    return this.docs.convert('QUOTE', id, t.to, { proforma: t.proforma });
  }

  @Post('sales-orders/:id/convert')
  @RequirePermission('SALES_ORDER', 'view')
  convertOrder(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>) {
    const t = target(body.to);
    return this.docs.convert('SALES_ORDER', id, t.to, { proforma: t.proforma });
  }

  @Post('sales-orders/:id/purchase-order')
  @RequirePermission('SALES_ORDER', 'view')
  purchaseFor(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PurchaseBody)) body: z.infer<typeof PurchaseBody>) {
    return this.docs.purchaseOrderFor(id, body.vendorId, body.lineIds);
  }

  /** A tax invoice from a sent proforma. */
  @Post('invoices/:id/convert')
  @RequirePermission('INVOICE', 'view')
  convertProforma(@Param('id', ParseUUIDPipe) id: string) {
    return this.docs.convert('INVOICE', id, 'INVOICE');
  }

  @Post('invoices/:id/issue')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'edit')
  issue(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(IssueBody)) body: z.infer<typeof IssueBody>) {
    return this.docs.issue(id, body);
  }
}
