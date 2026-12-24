import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, type OnModuleInit } from '@nestjs/common';
import { Decimal } from '@crm/money';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequirePermission, RequireSystemPermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { NumberingService } from '../../core/numbering/numbering.service';
import { moduleDef, type WriteContext } from '../../core/records/module-def';
import { RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import { NUMERIC_UNIT, RECURRING_CATEGORIES } from '../defs';
import { DocumentsService, type IssueInput } from '../documents/documents.service';
import { BILLING_TERMS, FREQUENCY_MONTHS, PRICE_FIELDS, termPrice, type BillingTerm } from '../licences/schedule';

const ymd = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const asDate = (v: string) => new Date(`${v}T00:00:00Z`);
const q3 = (v: Prisma.Decimal | Decimal | number | string) => new Decimal(String(v)).toFixed(3);
const invalid = (path: string, message: string) => AppError.badRequest('VALIDATION_FAILED', message, [{ path, message }]);

interface Move {
  productId: string;
  warehouseId: string;
  /** Signed: + in, − out. */
  quantity: Decimal;
  /** INVOICE: goods out when an invoice is issued; RETURN: back in when that invoice is cancelled. */
  kind: 'RECEIPT' | 'DELIVERY' | 'ADJUSTMENT' | 'INVOICE' | 'RETURN';
  date: string;
  refModule?: string;
  refId?: string;
  refNumber?: string;
  reason?: string;
  serials?: string[];
}

/**
 * Stock per product and warehouse, kept by an append-only ledger. Goods receipts (against purchase
 * orders) bring stock in, delivery challans (against sales orders) take it out, adjustments correct it.
 * Serial-tracked products need one serial number per unit, followed from vendor to customer.
 */
@Injectable()
export class InventoryService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
    private readonly numbering: NumberingService,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.onBeforeIssue((tx, invoiceId, input, number) => this.shipInvoice(tx, invoiceId, input, number));
    moduleDef('PRODUCT')!.hooks = { beforeWrite: (ctx) => this.checkProduct(ctx) };
    moduleDef('ASSET')!.hooks = { beforeWrite: (ctx) => this.checkAsset(ctx) };
  }

  /**
   * The category decides the rest: hardware is goods that may be stocked and bills once; software and AMC are
   * services billed monthly or annually at the price for that term; services bill once.
   */
  private async checkProduct({ input, existing, data }: WriteContext): Promise<void> {
    const v = (k: string) => (k in data ? data[k] : existing?.[k]);
    const category = (v('category') as string | undefined) ?? 'Hardware';
    const recurring = RECURRING_CATEGORIES.includes(category);
    data.productType = category === 'Hardware' ? 'GOODS' : 'SERVICE';
    data.billingType = recurring ? 'Recurring' : 'One-time';
    if (category !== 'Software' && v('licencePublisher')) data.licencePublisher = null;
    if (typeof input.unit === 'string' && NUMERIC_UNIT.test(input.unit)) throw invalid('unit', 'Use a unit name such as Nos, Users or Licences, not a number');

    if (category !== 'Hardware') {
      if (input.trackInventory || input.trackSerial) throw invalid(input.trackInventory ? 'trackInventory' : 'trackSerial', 'Only hardware can track stock');
      if (existing?.trackInventory && Number(existing.stockOnHand) > 0) {
        throw AppError.conflict('STOCK_ON_HAND', 'Adjust the stock to zero before changing this product from hardware');
      }
      data.trackInventory = false;
      data.trackSerial = false;
    } else {
      if (!existing && !('trackInventory' in input)) data.trackInventory = true;
      if (v('trackSerial') && !v('trackInventory')) throw invalid('trackSerial', 'Turn on stock tracking to track serial numbers');
      if (existing && 'trackInventory' in input && !input.trackInventory && Number(existing.stockOnHand) > 0) {
        throw AppError.conflict('STOCK_ON_HAND', 'Adjust the stock to zero before turning off stock tracking');
      }
    }

    if (recurring) {
      // Price book: a price per user per month for each term sold. A line on a term is priced at that rate × its months.
      const priced = BILLING_TERMS.filter((t) => v(PRICE_FIELDS[t]) != null);
      for (const t of priced) if (Number(v(PRICE_FIELDS[t])) < 0) throw invalid(PRICE_FIELDS[t], 'A price cannot be negative');
      if (!priced.length) throw invalid(PRICE_FIELDS.Annual, 'Enter a price per user per month for at least one billing term');
      let term = v('billingFrequency') as string | null;
      if (!term || !(BILLING_TERMS as readonly string[]).includes(term)) term = priced.includes('Annual') ? 'Annual' : priced[0]!;
      const rate = v(PRICE_FIELDS[term as BillingTerm]);
      if (rate == null) throw invalid(PRICE_FIELDS[term as BillingTerm], `Enter the ${term.toLowerCase()} price: it is the default billing term`);
      data.billingFrequency = term;
      data.unitPrice = termPrice(rate as string, term);
      const months = (v('termMonths') as number | null) ?? 12;
      if (months < 1 || months > 120) throw invalid('termMonths', 'The term is 1 to 120 months');
      const longest = Math.max(...priced.map((t) => FREQUENCY_MONTHS[t]!));
      if (months % longest !== 0) throw invalid('termMonths', `The term must be whole ${longest === 12 ? 'years' : `periods of ${longest} months`} for every term in the price book, e.g. ${longest} or ${longest * 3}`);
      data.termMonths = months;
    } else {
      if (v('unitPrice') == null) throw invalid('unitPrice', 'Unit price is required');
      for (const k of [...Object.values(PRICE_FIELDS), 'billingFrequency', 'termMonths']) data[k] = null;
    }
  }

  /** Units in stock come from receipts and adjustments; the record form handles the installed base. */
  private async checkAsset({ input, existing }: WriteContext): Promise<void> {
    if (!existing && input.status === 'In stock') {
      throw AppError.conflict('USE_STOCK_RECEIPT', 'Receive goods or post a stock adjustment to add serial numbers to stock');
    }
    if (existing && 'status' in input && input.status !== existing.status && (input.status === 'In stock' || existing.status === 'In stock')) {
      throw AppError.conflict('USE_STOCK_RECEIPT', 'Stock changes go through deliveries and stock adjustments');
    }
  }

  // ─────────────── Ledger ───────────────

  private async move(tx: Tx, m: Move): Promise<void> {
    const p = RequestContext.principal();
    const qty = new Prisma.Decimal(m.quantity.toFixed(3));
    if (qty.isNegative()) {
      // Lock the level row so two deliveries cannot both take the last unit.
      const level = await tx.$queryRaw<{ onHand: Prisma.Decimal }[]>`
        SELECT "onHand" FROM "StockLevel" WHERE "productId" = ${m.productId}::uuid AND "warehouseId" = ${m.warehouseId}::uuid FOR UPDATE`;
      const available = new Decimal(level[0]?.onHand?.toString() ?? '0');
      if (available.lessThan(m.quantity.abs())) {
        throw AppError.unprocessable('INSUFFICIENT_STOCK', `Only ${available.toFixed(3)} in stock in this warehouse`, {
          productId: m.productId, available: available.toFixed(3),
        });
      }
    }
    // Outgoing stock updates the locked row; an upsert would check the constraint on the negative insert row.
    const rows = qty.isNegative()
      ? await tx.$queryRaw<{ onHand: Prisma.Decimal }[]>`
        UPDATE "StockLevel" SET "onHand" = "onHand" + ${qty}, "updatedAt" = now()
        WHERE "productId" = ${m.productId}::uuid AND "warehouseId" = ${m.warehouseId}::uuid
        RETURNING "onHand"`
      : await tx.$queryRaw<{ onHand: Prisma.Decimal }[]>`
        INSERT INTO "StockLevel" (id, "tenantId", "productId", "warehouseId", "onHand", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${p.tenantId}::uuid, ${m.productId}::uuid, ${m.warehouseId}::uuid, ${qty}, now())
        ON CONFLICT ("productId", "warehouseId") DO UPDATE SET "onHand" = "StockLevel"."onHand" + EXCLUDED."onHand", "updatedAt" = now()
        RETURNING "onHand"`;
    const balance = rows[0]!.onHand;
    await tx.product.update({ where: { id: m.productId }, data: { stockOnHand: { increment: qty } } });
    await tx.stockMovement.create({
      data: {
        tenantId: p.tenantId, productId: m.productId, warehouseId: m.warehouseId, kind: m.kind, quantity: qty, balance,
        movementDate: asDate(m.date), refModule: m.refModule, refId: m.refId, refNumber: m.refNumber, reason: m.reason,
        serials: m.serials ?? [], createdBy: p.userId,
      },
    });
  }

  /** n serial numbers for n units: no blanks, no repeats. */
  private serialsFor(path: string, qty: Decimal, serials: string[] | undefined): string[] {
    const list = (serials ?? []).map((s) => s.trim()).filter(Boolean);
    if (!qty.isInteger()) throw invalid(path, 'Serial-tracked items move in whole units');
    if (list.length !== qty.toNumber()) throw invalid(`${path}.serials`, `Enter ${qty.toNumber()} serial number(s), one per unit`);
    const dupes = list.filter((s, i) => list.indexOf(s) !== i);
    if (dupes.length) throw invalid(`${path}.serials`, `Repeated serial number: ${dupes[0]}`);
    return list;
  }

  private async assertNewSerials(tx: Tx, productId: string, serials: string[], path: string) {
    if (!serials.length) return;
    const taken = await tx.asset.findMany({ where: { productId, serialNumber: { in: serials } }, select: { serialNumber: true } });
    if (taken.length) throw AppError.conflict('SERIAL_EXISTS', `Serial number already recorded: ${taken.map((t) => t.serialNumber).join(', ')}`, { path, serials: taken.map((t) => t.serialNumber) });
  }

  private async inStockSerials(tx: Tx, productId: string, warehouseId: string, serials: string[], path: string) {
    const found = await tx.asset.findMany({ where: { productId, warehouseId, status: 'In stock', deletedAt: null, serialNumber: { in: serials } } });
    const missing = serials.filter((s) => !found.some((f) => f.serialNumber === s));
    if (missing.length) throw invalid(`${path}.serials`, `Not in stock in this warehouse: ${missing.join(', ')}`);
    return found;
  }

  private async warehouse(tx: Tx, id: string | undefined | null) {
    const wh = id
      ? await tx.warehouse.findFirst({ where: { id, isActive: true } })
      : await tx.warehouse.findFirst({ where: { isDefault: true, isActive: true } });
    if (!wh) throw invalid('warehouseId', id ? 'Unknown warehouse' : 'Choose a warehouse');
    return wh;
  }

  // ─────────────── Goods receipts ───────────────

  async receive(purchaseOrderId: string, body: ReceiveBody) {
    await this.access.assertCan('INVENTORY', 'create');
    return this.db.tx(async (tx) => {
      const po = await this.records.findVisible(this.records.def('PURCHASE_ORDER'), purchaseOrderId, 'edit');
      if (['Cancelled', 'Received'].includes(po.status as string)) throw AppError.conflict('PO_CLOSED', `This purchase order is ${String(po.status).toLowerCase()}`);
      const wh = await this.warehouse(tx, body.warehouseId ?? (po.warehouseId as string | null));
      const date = body.receivedDate ?? todayIst();
      const poLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId }, include: { product: true } });
      const byId = new Map(poLines.map((l) => [l.id, l]));
      const lines = body.lines.filter((l) => Number(l.quantity) > 0);
      if (!lines.length) throw invalid('lines', 'Enter a quantity to receive');

      const id = randomUUID();
      const { number } = await this.numbering.allocate({ entityId: po.entityId as string, docType: 'GOODS_RECEIPT', documentDate: date, recordId: id });
      const p = RequestContext.principal();
      await tx.goodsReceipt.create({
        data: { id, tenantId: p.tenantId, number, entityId: po.entityId as string, purchaseOrderId, warehouseId: wh.id, receivedDate: asDate(date), notes: body.notes, createdBy: p.userId },
      });
      for (const [i, l] of lines.entries()) {
        const path = `lines.${i}`;
        const pl = byId.get(l.lineId);
        if (!pl) throw invalid(`${path}.lineId`, 'Not a line of this purchase order');
        if (!pl.productId || !pl.product) throw invalid(`${path}.lineId`, 'Only product lines can be received');
        const qty = new Decimal(l.quantity);
        const open = new Decimal(pl.quantity.toString()).minus(pl.receivedQty.toString());
        if (qty.greaterThan(open)) throw invalid(`${path}.quantity`, `Only ${open.toFixed(3)} still to receive on this line`);
        const serials = pl.product.trackSerial ? this.serialsFor(path, qty, l.serials) : [];
        await this.assertNewSerials(tx, pl.productId, serials, path);
        await tx.goodsReceiptLine.create({
          data: { tenantId: p.tenantId, receiptId: id, purchaseOrderLineId: pl.id, productId: pl.productId, quantity: qty.toFixed(3), serials },
        });
        await tx.purchaseOrderLine.update({ where: { id: pl.id }, data: { receivedQty: { increment: qty.toFixed(3) } } });
        if (pl.product.trackInventory) {
          await this.move(tx, {
            productId: pl.productId, warehouseId: wh.id, quantity: qty, kind: 'RECEIPT', date,
            refModule: 'PURCHASE_ORDER', refId: purchaseOrderId, refNumber: number, serials,
          });
        }
        if (serials.length) {
          await tx.asset.createMany({
            data: serials.map((serialNumber) => ({
              tenantId: p.tenantId, serialNumber, productId: pl.productId!, status: 'In stock', warehouseId: wh.id,
              vendorId: po.vendorId as string, purchaseOrderId, goodsReceiptId: id, receivedDate: asDate(date),
              ownerId: po.ownerId as string, createdBy: p.userId,
            })),
          });
        }
      }
      const after = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId, productId: { not: null } } });
      const complete = after.every((l) => new Decimal(l.receivedQty.toString()).greaterThanOrEqualTo(l.quantity.toString()));
      await tx.purchaseOrder.update({
        where: { id: purchaseOrderId },
        data: { status: complete ? 'Received' : 'Partially received', version: { increment: 1 } },
      });
      return this.receipt(tx, id);
    });
  }

  private async receipt(tx: Tx, id: string) {
    const r = await tx.goodsReceipt.findUniqueOrThrow({
      where: { id },
      include: { warehouse: { select: { id: true, name: true } }, lines: { include: { product: { select: { id: true, name: true } } } } },
    });
    return { ...r, receivedDate: ymd(r.receivedDate), lines: r.lines.map((l) => ({ ...l, quantity: q3(l.quantity) })) };
  }

  async receipts(purchaseOrderId: string) {
    await this.records.get('PURCHASE_ORDER', purchaseOrderId);
    return this.db.tx(async (tx) => {
      const ids = await tx.goodsReceipt.findMany({ where: { purchaseOrderId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      return Promise.all(ids.map((r) => this.receipt(tx, r.id)));
    });
  }

  // ─────────────── Stock out on invoice ───────────────

  private async stockOutOn(tx: Tx): Promise<'DELIVERY' | 'INVOICE'> {
    const s = await tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { stockOutOn: true } });
    return s?.stockOutOn === 'INVOICE' ? 'INVOICE' : 'DELIVERY';
  }

  /**
   * What an invoice would take out of stock: its goods lines of stock-tracked products. A line billing a sales order line
   * takes only what has not been delivered on that order line yet, so a delivery and an invoice never both take it.
   */
  private async shipPlan(tx: Tx, invoiceId: string) {
    const inv = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      include: { lines: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { id: true, name: true, trackInventory: true, trackSerial: true } } } } },
    });
    const plan: { index: number; line: (typeof inv.lines)[number]; qty: Decimal; soLine: { id: string; salesOrderId: string } | null }[] = [];
    for (const [index, line] of inv.lines.entries()) {
      if (line.isService || !line.productId || !line.product?.trackInventory) continue;
      let qty = new Decimal(line.quantity.toString());
      let soLine: { id: string; salesOrderId: string } | null = null;
      if (line.orderLineId) {
        const so = await tx.salesOrderLine.findUnique({ where: { id: line.orderLineId }, select: { id: true, salesOrderId: true, quantity: true, deliveredQty: true } });
        if (so) {
          const open = new Decimal(so.quantity.toString()).minus(so.deliveredQty.toString());
          qty = Decimal.min(qty, Decimal.max(open, 0));
          soLine = { id: so.id, salesOrderId: so.salesOrderId };
        }
      }
      if (qty.greaterThan(0)) plan.push({ index, line, qty, soLine });
    }
    return { inv, plan };
  }

  /** On issue, when the organisation takes stock out on invoice: move the goods out, with their serial numbers. */
  private async shipInvoice(tx: Tx, invoiceId: string, input: IssueInput, number: string): Promise<void> {
    if ((await this.stockOutOn(tx)) !== 'INVOICE') return;
    const { inv, plan } = await this.shipPlan(tx, invoiceId);
    if (!plan.length) return;
    const wh = await this.warehouse(tx, input.warehouseId ?? inv.warehouseId);
    const serialsByLine = new Map((input.lines ?? []).map((l) => [l.lineId, l.serials ?? []]));
    const date = ymd(inv.invoiceDate) ?? todayIst();
    const orders = new Set<string>();
    for (const { index, line, qty, soLine } of plan) {
      const path = `lines.${index}`;
      const productId = line.productId!;
      const serials = line.product!.trackSerial ? this.serialsFor(path, qty, serialsByLine.get(line.id)) : [];
      if (serials.length) await this.inStockSerials(tx, productId, wh.id, serials, path);
      await this.move(tx, { productId, warehouseId: wh.id, quantity: qty.negated(), kind: 'INVOICE', date, refModule: 'INVOICE', refId: invoiceId, refNumber: number, serials });
      await tx.invoiceLine.update({ where: { id: line.id }, data: { shippedQty: qty.toFixed(3), serials } });
      if (soLine) {
        await tx.salesOrderLine.update({ where: { id: soLine.id }, data: { deliveredQty: { increment: qty.toFixed(3) } } });
        orders.add(soLine.salesOrderId);
      }
      if (serials.length) {
        await tx.asset.updateMany({
          where: { productId, warehouseId: wh.id, status: 'In stock', serialNumber: { in: serials } },
          data: {
            status: 'Delivered', warehouseId: null, accountId: inv.accountId, invoiceId, salesOrderId: soLine?.salesOrderId ?? inv.salesOrderId,
            deliveredDate: asDate(date), version: { increment: 1 },
          },
        });
      }
    }
    await tx.invoice.update({ where: { id: invoiceId }, data: { warehouseId: wh.id } });
    for (const so of orders) await this.markDeliveredIfComplete(tx, so);
  }

  private async markDeliveredIfComplete(tx: Tx, salesOrderId: string) {
    const goods = await tx.salesOrderLine.findMany({ where: { salesOrderId, isService: false, productId: { not: null } } });
    if (goods.every((l) => new Decimal(l.deliveredQty.toString()).greaterThanOrEqualTo(l.quantity.toString()))) {
      await tx.salesOrder.updateMany({ where: { id: salesOrderId, status: 'Confirmed' }, data: { status: 'Delivered', version: { increment: 1 } } });
    }
  }

  /** A cancelled invoice that took stock out puts it back: the goods return to its warehouse and the serials to stock. */
  async returnInvoiceStock(tx: Tx, invoiceId: string): Promise<number> {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
    const shipped = inv.lines.filter((l) => new Decimal(l.shippedQty.toString()).greaterThan(0) && l.productId);
    if (!shipped.length || !inv.warehouseId) return 0;
    const date = todayIst();
    for (const l of shipped) {
      const qty = new Decimal(l.shippedQty.toString());
      await this.move(tx, {
        productId: l.productId!, warehouseId: inv.warehouseId, quantity: qty, kind: 'RETURN', date,
        refModule: 'INVOICE', refId: invoiceId, refNumber: inv.number ?? undefined, reason: 'Invoice cancelled', serials: l.serials,
      });
      if (l.serials.length) {
        await tx.asset.updateMany({
          where: { productId: l.productId!, invoiceId, serialNumber: { in: l.serials } },
          data: { status: 'In stock', warehouseId: inv.warehouseId, accountId: null, invoiceId: null, salesOrderId: null, deliveredDate: null, version: { increment: 1 } },
        });
      }
      if (l.orderLineId) {
        const so = await tx.salesOrderLine.update({ where: { id: l.orderLineId }, data: { deliveredQty: { decrement: qty.toFixed(3) } }, select: { salesOrderId: true } });
        await tx.salesOrder.updateMany({ where: { id: so.salesOrderId, status: 'Delivered' }, data: { status: 'Confirmed', version: { increment: 1 } } });
      }
    }
    return shipped.length;
  }

  /**
   * An invoice's stock: for a draft when stock goes out on invoice, what issuing it will take (so the serials can be
   * chosen); for every invoice, the serial numbers of its goods, from the invoice itself or the order's delivery challans.
   */
  async invoiceStock(invoiceId: string) {
    const row = await this.records.get('INVOICE', invoiceId);
    return this.db.tx(async (tx) => {
      const mode = await this.stockOutOn(tx);
      const toShip = mode === 'INVOICE' && row.status === 'Draft'
        ? (await this.shipPlan(tx, invoiceId)).plan.map(({ line, qty }) => ({
          lineId: line.id, productId: line.productId!, product: line.product!.name, description: line.description,
          quantity: qty.toFixed(3), trackSerial: line.product!.trackSerial,
        }))
        : [];
      const lines = await tx.invoiceLine.findMany({
        where: { invoiceId, productId: { not: null }, isService: false }, orderBy: { sortOrder: 'asc' },
        include: { product: { select: { name: true, trackSerial: true } } },
      });
      const serials = [];
      for (const l of lines) {
        const sources: { kind: 'INVOICE' | 'DELIVERY'; number: string | null; date: string | null; serials: string[] }[] = [];
        if (l.serials.length) sources.push({ kind: 'INVOICE', number: row.number as string | null, date: ymd(row.invoiceDate), serials: l.serials });
        if (l.orderLineId) {
          const dl = await tx.deliveryLine.findMany({
            where: { salesOrderLineId: l.orderLineId }, include: { delivery: { select: { number: true, deliveryDate: true } } }, orderBy: { delivery: { createdAt: 'asc' } },
          });
          for (const d of dl) if (d.serials.length) sources.push({ kind: 'DELIVERY', number: d.delivery.number, date: ymd(d.delivery.deliveryDate), serials: d.serials });
        }
        if (sources.length || l.product?.trackSerial) {
          serials.push({ lineId: l.id, product: l.product?.name ?? l.description, quantity: q3(l.quantity), sources });
        }
      }
      const warehouse = row.warehouseId ? await tx.warehouse.findUnique({ where: { id: row.warehouseId as string }, select: { id: true, name: true } }) : null;
      return { mode, salesOrderId: (row.salesOrderId as string | null) ?? null, warehouse, toShip, serials };
    });
  }

  async stockSettings() {
    return this.db.tx(async (tx) => ({ stockOutOn: await this.stockOutOn(tx) }));
  }

  async updateStockSettings(body: { stockOutOn: 'DELIVERY' | 'INVOICE' }) {
    const tenantId = RequestContext.principal().tenantId;
    await this.db.tx((tx) => tx.orgSettings.upsert({ where: { tenantId }, create: { tenantId, stockOutOn: body.stockOutOn }, update: { stockOutOn: body.stockOutOn } }));
    return this.stockSettings();
  }

  // ─────────────── Deliveries ───────────────

  async deliver(salesOrderId: string, body: DeliverBody) {
    await this.access.assertCan('INVENTORY', 'create');
    return this.db.tx(async (tx) => {
      const so = await this.records.findVisible(this.records.def('SALES_ORDER'), salesOrderId, 'edit');
      if (so.status !== 'Confirmed') throw AppError.conflict('ORDER_NOT_CONFIRMED', 'Confirm the sales order before delivering goods');
      const wh = await this.warehouse(tx, body.warehouseId);
      const date = body.deliveryDate ?? todayIst();
      const soLines = await tx.salesOrderLine.findMany({ where: { salesOrderId }, include: { product: true } });
      const byId = new Map(soLines.map((l) => [l.id, l]));
      const lines = body.lines.filter((l) => Number(l.quantity) > 0);
      if (!lines.length) throw invalid('lines', 'Enter a quantity to deliver');

      const id = randomUUID();
      const { number } = await this.numbering.allocate({ entityId: so.entityId as string, docType: 'DELIVERY_CHALLAN', documentDate: date, recordId: id });
      const p = RequestContext.principal();
      await tx.delivery.create({
        data: { id, tenantId: p.tenantId, number, entityId: so.entityId as string, salesOrderId, warehouseId: wh.id, deliveryDate: asDate(date), notes: body.notes, createdBy: p.userId },
      });
      for (const [i, l] of lines.entries()) {
        const path = `lines.${i}`;
        const sl = byId.get(l.lineId);
        if (!sl) throw invalid(`${path}.lineId`, 'Not a line of this sales order');
        if (sl.isService || !sl.productId || !sl.product) throw invalid(`${path}.lineId`, 'Only goods lines are delivered');
        const qty = new Decimal(l.quantity);
        const open = new Decimal(sl.quantity.toString()).minus(sl.deliveredQty.toString());
        if (qty.greaterThan(open)) throw invalid(`${path}.quantity`, `Only ${open.toFixed(3)} still to deliver on this line`);
        const serials = sl.product.trackSerial ? this.serialsFor(path, qty, l.serials) : [];
        if (serials.length) await this.inStockSerials(tx, sl.productId, wh.id, serials, path);
        await tx.deliveryLine.create({
          data: { tenantId: p.tenantId, deliveryId: id, salesOrderLineId: sl.id, productId: sl.productId, quantity: qty.toFixed(3), serials },
        });
        await tx.salesOrderLine.update({ where: { id: sl.id }, data: { deliveredQty: { increment: qty.toFixed(3) } } });
        if (sl.product.trackInventory) {
          await this.move(tx, {
            productId: sl.productId, warehouseId: wh.id, quantity: qty.negated(), kind: 'DELIVERY', date,
            refModule: 'SALES_ORDER', refId: salesOrderId, refNumber: number, serials,
          });
        }
        if (serials.length) {
          await tx.asset.updateMany({
            where: { productId: sl.productId, warehouseId: wh.id, status: 'In stock', serialNumber: { in: serials } },
            data: {
              status: 'Delivered', warehouseId: null, accountId: so.accountId as string, salesOrderId, deliveryId: id,
              deliveredDate: asDate(date), version: { increment: 1 },
            },
          });
        }
      }
      const goods = (await tx.salesOrderLine.findMany({ where: { salesOrderId, isService: false, productId: { not: null } } }));
      if (goods.every((l) => new Decimal(l.deliveredQty.toString()).greaterThanOrEqualTo(l.quantity.toString()))) {
        await tx.salesOrder.update({ where: { id: salesOrderId }, data: { status: 'Delivered', version: { increment: 1 } } });
      }
      return this.delivery(tx, id);
    });
  }

  private async delivery(tx: Tx, id: string) {
    const d = await tx.delivery.findUniqueOrThrow({
      where: { id },
      include: { warehouse: { select: { id: true, name: true } }, lines: { include: { product: { select: { id: true, name: true } } } } },
    });
    return { ...d, deliveryDate: ymd(d.deliveryDate), lines: d.lines.map((l) => ({ ...l, quantity: q3(l.quantity) })) };
  }

  async deliveries(salesOrderId: string) {
    await this.records.get('SALES_ORDER', salesOrderId);
    return this.db.tx(async (tx) => {
      const ids = await tx.delivery.findMany({ where: { salesOrderId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      return Promise.all(ids.map((r) => this.delivery(tx, r.id)));
    });
  }

  // ─────────────── Adjustments ───────────────

  async adjust(body: AdjustBody) {
    return this.db.tx(async (tx) => {
      if (!(await this.records.isVisible('PRODUCT', body.productId))) throw invalid('productId', 'Unknown product');
      const product = await tx.product.findUniqueOrThrow({ where: { id: body.productId } });
      if (!product.trackInventory) throw invalid('productId', 'Turn on stock tracking for this product first');
      const wh = await this.warehouse(tx, body.warehouseId);
      const qty = new Decimal(body.quantity);
      if (qty.isZero()) throw invalid('quantity', 'Enter a quantity to add or remove');
      const date = body.date ?? todayIst();
      const p = RequestContext.principal();
      let serials: string[] = [];
      if (product.trackSerial) {
        serials = this.serialsFor('quantity', qty.abs(), body.serials);
        if (qty.isPositive()) {
          await this.assertNewSerials(tx, product.id, serials, 'serials');
        } else {
          await this.inStockSerials(tx, product.id, wh.id, serials, 'adjustment');
        }
      }
      await this.move(tx, { productId: product.id, warehouseId: wh.id, quantity: qty, kind: 'ADJUSTMENT', date, reason: body.reason, serials });
      if (serials.length && qty.isPositive()) {
        await tx.asset.createMany({
          data: serials.map((serialNumber) => ({
            tenantId: p.tenantId, serialNumber, productId: product.id, status: 'In stock', warehouseId: wh.id,
            receivedDate: asDate(date), ownerId: p.userId, createdBy: p.userId, notes: body.reason,
          })),
        });
      } else if (serials.length) {
        await tx.asset.updateMany({
          where: { productId: product.id, warehouseId: wh.id, status: 'In stock', serialNumber: { in: serials } },
          data: { status: 'Damaged', warehouseId: null, notes: body.reason, version: { increment: 1 } },
        });
      }
      return this.levels({ productId: product.id });
    });
  }

  // ─────────────── Reads ───────────────

  async levels(q: { productId?: string; warehouseId?: string; low?: boolean; q?: string }) {
    return this.db.tx(async (tx) => {
      const products = await tx.product.findMany({
        where: {
          trackInventory: true, deletedAt: null,
          ...(q.productId ? { id: q.productId } : {}),
          ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
        include: { stockLevels: { include: { warehouse: { select: { id: true, name: true } } } } },
        orderBy: { name: 'asc' }, take: 500,
      });
      const rows = products.map((p) => {
        const levels = p.stockLevels.filter((l) => !q.warehouseId || l.warehouseId === q.warehouseId);
        const onHand = levels.reduce((a, l) => a.plus(l.onHand.toString()), new Decimal(0));
        const reorder = p.reorderLevel ? new Decimal(p.reorderLevel.toString()) : null;
        return {
          productId: p.id, name: p.name, code: p.code, unit: p.unit, trackSerial: p.trackSerial,
          onHand: onHand.toFixed(3), reorderLevel: reorder?.toFixed(3) ?? null, low: !!reorder && onHand.lessThanOrEqualTo(reorder),
          purchasePrice: p.purchasePrice?.toFixed(2) ?? null,
          value: p.purchasePrice ? onHand.times(p.purchasePrice.toString()).toFixed(2) : null,
          warehouses: levels.map((l) => ({ id: l.warehouse.id, name: l.warehouse.name, onHand: q3(l.onHand) })),
        };
      });
      return q.low ? rows.filter((r) => r.low) : rows;
    });
  }

  async summary() {
    const rows = await this.levels({});
    const value = rows.reduce((a, r) => a.plus(r.value ?? 0), new Decimal(0));
    const units = rows.reduce((a, r) => a.plus(r.onHand), new Decimal(0));
    return this.db.tx(async (tx) => ({
      trackedProducts: rows.length,
      unitsOnHand: units.toFixed(3),
      stockValue: value.toFixed(2),
      lowStock: rows.filter((r) => r.low).length,
      outOfStock: rows.filter((r) => Number(r.onHand) <= 0).length,
      serialsInStock: await tx.asset.count({ where: { status: 'In stock', deletedAt: null } }),
      openPurchaseOrders: await tx.purchaseOrder.count({ where: { deletedAt: null, status: { in: ['Issued', 'Partially received'] } } }),
      ordersToDeliver: await tx.salesOrder.count({
        where: { deletedAt: null, status: 'Confirmed', lines: { some: { isService: false, productId: { not: null } } } },
      }),
    }));
  }

  async movements(q: { productId?: string; warehouseId?: string; limit: number; before?: string }) {
    return this.db.tx(async (tx) => {
      const rows = await tx.stockMovement.findMany({
        where: {
          ...(q.productId ? { productId: q.productId } : {}),
          ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
          ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
        },
        include: { product: { select: { id: true, name: true } }, warehouse: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' }, take: q.limit,
      });
      return rows.map((r) => ({ ...r, quantity: q3(r.quantity), balance: q3(r.balance), movementDate: ymd(r.movementDate) }));
    });
  }

/** Which of these serial numbers a product already has on record (for checking a paste before a receipt). */
  async checkSerials(productId: string, serials: string[]) {
    const list = [...new Set(serials.map((x) => x.trim()).filter(Boolean))];
    const taken = list.length
      ? await this.db.tx((tx) => tx.asset.findMany({ where: { productId, serialNumber: { in: list } }, select: { serialNumber: true, status: true } }))
      : [];
    return { taken: taken.map((t) => ({ serialNumber: t.serialNumber, status: t.status })) };
  }

  /**
   * Serial numbers in stock for a product, oldest receipt first (FIFO), each with where it came from: the goods receipt,
   * purchase order, vendor and date. With salesOrderId, serials bought on a purchase order raised for that sales order
   * (back-to-back) are marked forOrder, so a delivery can take exactly those.
   */
  async availableSerials(productId: string, warehouseId?: string, salesOrderId?: string) {
    const rows = await this.db.tx((tx) => tx.asset.findMany({
      where: { productId, status: 'In stock', deletedAt: null, ...(warehouseId ? { warehouseId } : {}) },
      select: {
        id: true, serialNumber: true, warehouseId: true, receivedDate: true, createdAt: true,
        warehouse: { select: { name: true } },
        goodsReceipt: { select: { id: true, number: true, receivedDate: true } },
        purchaseOrder: { select: { id: true, number: true, salesOrderId: true } },
        vendor: { select: { id: true, name: true } },
      },
      orderBy: [{ receivedDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { serialNumber: 'asc' }],
      take: 5000,
    }));
    return rows.map((r) => ({
      id: r.id, serialNumber: r.serialNumber, warehouseId: r.warehouseId, warehouse: r.warehouse?.name ?? null,
      receivedDate: (r.receivedDate ?? r.goodsReceipt?.receivedDate)?.toISOString().slice(0, 10) ?? null,
      goodsReceipt: r.goodsReceipt ? { id: r.goodsReceipt.id, number: r.goodsReceipt.number } : null,
      purchaseOrder: r.purchaseOrder ? { id: r.purchaseOrder.id, number: r.purchaseOrder.number } : null,
      vendor: r.vendor?.name ?? null,
      forOrder: !!salesOrderId && r.purchaseOrder?.salesOrderId === salesOrderId,
    }));
  }

  // ─────────────── Warehouses ───────────────

  listWarehouses(all = false) {
    return this.db.tx((tx) => tx.warehouse.findMany({ where: all ? {} : { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] }));
  }

  async saveWarehouse(id: string | null, body: WarehouseBody) {
    return this.db.tx(async (tx) => {
      if (body.isDefault) await tx.warehouse.updateMany({ where: { isDefault: true, ...(id ? { id: { not: id } } : {}) }, data: { isDefault: false } });
      const data = { ...body, address: body.address === undefined ? undefined : body.address ?? Prisma.DbNull };
      if (id) return tx.warehouse.update({ where: { id }, data });
      return tx.warehouse.create({ data: { ...data, name: body.name!, tenantId: RequestContext.principal().tenantId } });
    });
  }
}

const zQty = z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity with up to 3 decimals'));
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');
const MoveLine = z.object({ lineId: zUuid, quantity: zQty, serials: z.array(z.string().trim().min(1).max(100)).max(1000).optional() }).strict();
const ReceiveBody = z.object({
  warehouseId: zUuid.optional(), receivedDate: zDate.optional(), notes: z.string().max(2000).optional(), lines: z.array(MoveLine).min(1).max(200),
}).strict();
type ReceiveBody = z.infer<typeof ReceiveBody>;
const DeliverBody = z.object({
  warehouseId: zUuid.optional(), deliveryDate: zDate.optional(), notes: z.string().max(2000).optional(), lines: z.array(MoveLine).min(1).max(200),
}).strict();
type DeliverBody = z.infer<typeof DeliverBody>;
const AdjustBody = z.object({
  productId: zUuid, warehouseId: zUuid.optional(),
  quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^-?\d{1,10}(\.\d{1,3})?$/, 'Use + to add or - to remove, e.g. -2')),
  reason: z.string().trim().min(1, 'Give a reason').max(200), date: zDate.optional(),
  serials: z.array(z.string().trim().min(1).max(100)).max(1000).optional(),
}).strict();
type AdjustBody = z.infer<typeof AdjustBody>;
const zAddress = z.object({
  line1: z.string().trim().max(200), line2: z.string().trim().max(200).optional(), city: z.string().trim().max(100),
  stateCode: z.string().max(2), pincode: z.string().regex(/^\d{6}$/), country: z.string().length(2).default('IN'),
}).strict();
const WarehouseBody = z.object({
  name: z.string().trim().min(1).max(100).optional(), code: z.string().trim().max(20).nullable().optional(),
  stateCode: z.string().max(2).nullable().optional(), address: zAddress.nullable().optional(),
  isDefault: z.boolean().optional(), isActive: z.boolean().optional(),
}).strict();
type WarehouseBody = z.infer<typeof WarehouseBody>;
const LevelsQuery = z.object({
  productId: zUuid.optional(), warehouseId: zUuid.optional(), q: z.string().trim().max(100).optional(),
  low: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
}).strict();
const MovementsQuery = z.object({
  productId: zUuid.optional(), warehouseId: zUuid.optional(), before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
const SerialsQuery = z.object({ productId: zUuid, warehouseId: zUuid.optional(), salesOrderId: zUuid.optional() }).strict();
const StockSettingsBody = z.object({ stockOutOn: z.enum(['DELIVERY', 'INVOICE']) }).strict();
const SerialsCheck = z.object({ productId: zUuid, serials: z.array(z.string().max(100)).max(5000) }).strict();

@Controller()
export class InventoryController {
  constructor(private readonly inv: InventoryService) {}

  @Get('inventory/summary')
  @RequirePermission('INVENTORY', 'view')
  summary() { return this.inv.summary(); }

  @Get('inventory/stock')
  @RequirePermission('INVENTORY', 'view')
  stock(@Query(new ZodPipe(LevelsQuery)) q: z.infer<typeof LevelsQuery>) { return this.inv.levels(q); }

  @Get('inventory/movements')
  @RequirePermission('INVENTORY', 'view')
  movements(@Query(new ZodPipe(MovementsQuery)) q: z.infer<typeof MovementsQuery>) { return this.inv.movements(q); }

  @Get('inventory/serials/available')
  @RequirePermission('INVENTORY', 'view')
  serials(@Query(new ZodPipe(SerialsQuery)) q: z.infer<typeof SerialsQuery>) { return this.inv.availableSerials(q.productId, q.warehouseId, q.salesOrderId); }

  @Get('invoices/:id/stock')
  @RequirePermission('INVOICE', 'view')
  invoiceStock(@Param('id', ParseUUIDPipe) id: string) { return this.inv.invoiceStock(id); }

  @Get('admin/inventory-settings')
  @RequireSystemPermission('settings.manage')
  stockSettings() { return this.inv.stockSettings(); }

  @Patch('admin/inventory-settings')
  @RequireSystemPermission('settings.manage')
  updateStockSettings(@Body(new ZodPipe(StockSettingsBody)) b: z.infer<typeof StockSettingsBody>) { return this.inv.updateStockSettings(b); }

  @Post('inventory/serials/check')
  @HttpCode(200)
  @RequirePermission('INVENTORY', 'view')
  checkSerials(@Body(new ZodPipe(SerialsCheck)) b: z.infer<typeof SerialsCheck>) { return this.inv.checkSerials(b.productId, b.serials); }

  @Post('inventory/adjustments')
  @HttpCode(200)
  @RequirePermission('INVENTORY', 'create')
  adjust(@Body(new ZodPipe(AdjustBody)) body: AdjustBody) { return this.inv.adjust(body); }

  @Post('purchase-orders/:id/receive')
  @RequirePermission('PURCHASE_ORDER', 'edit')
  receive(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReceiveBody)) body: ReceiveBody) { return this.inv.receive(id, body); }

  @Get('purchase-orders/:id/receipts')
  @RequirePermission('PURCHASE_ORDER', 'view')
  receipts(@Param('id', ParseUUIDPipe) id: string) { return this.inv.receipts(id); }

  @Post('sales-orders/:id/deliver')
  @RequirePermission('SALES_ORDER', 'edit')
  deliver(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DeliverBody)) body: DeliverBody) { return this.inv.deliver(id, body); }

  @Get('sales-orders/:id/deliveries')
  @RequirePermission('SALES_ORDER', 'view')
  deliveries(@Param('id', ParseUUIDPipe) id: string) { return this.inv.deliveries(id); }

  /** Any signed-in user: warehouse pickers on forms. */
  @Get('warehouses')
  warehouses() { return this.inv.listWarehouses(); }

  @Get('admin/warehouses')
  @RequireSystemPermission('settings.manage')
  allWarehouses() { return this.inv.listWarehouses(true); }

  @Post('admin/warehouses')
  @RequireSystemPermission('settings.manage')
  createWarehouse(@Body(new ZodPipe(WarehouseBody.required({ name: true }))) body: WarehouseBody) { return this.inv.saveWarehouse(null, body); }

  @Patch('admin/warehouses/:id')
  @RequireSystemPermission('settings.manage')
  updateWarehouse(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(WarehouseBody)) body: WarehouseBody) { return this.inv.saveWarehouse(id, body); }
}
