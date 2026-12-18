import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Decimal } from '@crm/money';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequirePermission } from '../../core/access/decorators';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import { billLine, type ProrataBreakdown, type Schedule } from './schedule';

type Row = Record<string, unknown>;
const ymd = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const q3 = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(3);
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');

/** Orders whose licences count: a draft or cancelled add-on adds nothing yet. */
export const COUNTED_STATUSES = ['Confirmed', 'Delivered'];

type ParentLine = NonNullable<Awaited<ReturnType<LicencesService['parentLine']>>>;

/**
 * Customer licences are ordinary sales order lines for recurring products: the line carries the service
 * start, the period it bills and the licence end date. Adding licences later is a new "Add-on" sales order
 * whose lines point at the original line (parentLineId): same price, same end date, billed pro rata from the
 * add-on date to the end of the billing period the original order covers.
 */
@Injectable()
export class LicencesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
  ) {}

  /** The original line an add-on points at (following add-on chains back to it), with its order and product. */
  async parentLine(tx: Tx, lineId: string) {
    let line = await tx.salesOrderLine.findUnique({ where: { id: lineId }, include: { salesOrder: true, product: true } });
    for (let i = 0; line?.parentLineId && i < 10; i++) {
      line = await tx.salesOrderLine.findUnique({ where: { id: line.parentLineId }, include: { salesOrder: true, product: true } });
    }
    return line;
  }

  private schedule(line: ParentLine): Schedule | null {
    const start = ymd(line.serviceStart);
    const end = ymd(line.termEnd);
    if (!start || !end) return null;
    return { termStart: start, termEnd: end, billingFrequency: line.billingTerm ?? line.product?.billingFrequency ?? 'Annual' };
  }

  /**
   * Price one add-on line: the original line's product, price, discount and GST, pro rata from the start date.
   * Used by the documents service for sales order and invoice lines that carry parentLineId.
   */
  async priceAddOn(tx: Tx, input: { parentLineId: string; quantity: string; serviceStart?: string | null; isNew: boolean }, date: string, accountId: string | null) {
    const parent = await this.parentLine(tx, input.parentLineId);
    if (!parent || parent.salesOrder.deletedAt || !(await this.records.isVisible('SALES_ORDER', parent.salesOrderId))) {
      throw new LineProblem('parentLineId', 'Unknown order line');
    }
    if (parent.salesOrder.accountId !== accountId) throw new LineProblem('parentLineId', 'That order line belongs to another account');
    if (input.isNew && !COUNTED_STATUSES.includes(parent.salesOrder.status)) {
      throw AppError.unprocessable('ORDER_NOT_CONFIRMED', 'Licences can be added once the original order is confirmed');
    }
    const s = this.schedule(parent);
    if (!s) throw new LineProblem('parentLineId', 'That order line is not a licence (no service period)');
    const start = input.serviceStart ?? date;
    const unitPrice = parent.unitPrice.toFixed(2);
    const b = billLine(s, start, unitPrice, input.quantity);
    if (!b) throw new LineProblem('serviceStart', `The start date must fall within the licence (${s.termStart} to ${s.termEnd})`);
    return {
      parentLineId: parent.id, productId: parent.productId, unitPrice, billingTerm: parent.billingTerm as 'Monthly' | 'Annual' | null, discountPercent: parent.discountPercent.toFixed(2),
      taxRate: parent.taxRate.toFixed(2), hsnSac: parent.hsnSac, unit: parent.unit, isService: parent.isService,
      serviceStart: start, serviceEnd: b.periodEnd, termEnd: s.termEnd, prorata: b as ProrataBreakdown, gross: new Decimal(b.amount),
    };
  }

  /** The licences on an order: each recurring line with its add-ons and the current count. */
  async forOrder(orderId: string) {
    const order = await this.records.get('SALES_ORDER', orderId);
    const rootId = (order.orderType === 'Add-on' && order.parentOrderId ? order.parentOrderId : order.id) as string;
    return this.db.tx(async (tx) => {
      const root = await tx.salesOrder.findUniqueOrThrow({ where: { id: rootId } });
      const lines = await tx.salesOrderLine.findMany({
        where: { salesOrderId: rootId, parentLineId: null, termEnd: { not: null } },
        include: {
          product: { select: { id: true, name: true, billingFrequency: true } },
          addOnLines: { include: { salesOrder: { select: { id: true, number: true, status: true, deletedAt: true, orderDate: true } } }, orderBy: { serviceStart: 'asc' } },
        },
        orderBy: { sortOrder: 'asc' },
      });
      return {
        order: { id: root.id, number: root.number, status: root.status, accountId: root.accountId },
        lines: lines.map((l) => this.position(l)),
      };
    });
  }

  private position(l: {
    id: string; description: string; unit: string | null; quantity: Decimal | Prisma.Decimal; unitPrice: Decimal | Prisma.Decimal; taxRate: Decimal | Prisma.Decimal;
    discountPercent: Decimal | Prisma.Decimal; serviceStart: Date | null; serviceEnd: Date | null; termEnd: Date | null; billingTerm: string | null;
    product: { id: string; name: string; billingFrequency: string | null } | null;
    addOnLines: { id: string; quantity: Decimal | Prisma.Decimal; serviceStart: Date | null; serviceEnd: Date | null; taxable: Decimal | Prisma.Decimal; salesOrder: { id: string; number: string | null; status: string; deletedAt: Date | null } }[];
  }) {
    const addOns = l.addOnLines.filter((a) => !a.salesOrder.deletedAt && a.salesOrder.status !== 'Cancelled');
    const counted = addOns.filter((a) => COUNTED_STATUSES.includes(a.salesOrder.status));
    const added = counted.reduce((s, a) => s.plus(String(a.quantity)), new Decimal(0));
    const pending = addOns.filter((a) => !COUNTED_STATUSES.includes(a.salesOrder.status)).reduce((s, a) => s.plus(String(a.quantity)), new Decimal(0));
    return {
      lineId: l.id, description: l.description, unit: l.unit, product: l.product,
      billingFrequency: l.billingTerm ?? l.product?.billingFrequency ?? 'Annual',
      quantity: q3(l.quantity), added: added.toFixed(3), pending: pending.toFixed(3), current: added.plus(String(l.quantity)).toFixed(3),
      unitPrice: new Decimal(String(l.unitPrice)).toFixed(2), discountPercent: new Decimal(String(l.discountPercent)).toFixed(2), taxRate: new Decimal(String(l.taxRate)).toFixed(2),
      serviceStart: ymd(l.serviceStart), serviceEnd: ymd(l.serviceEnd), termEnd: ymd(l.termEnd),
      addOns: addOns.map((a) => ({
        lineId: a.id, quantity: q3(a.quantity), serviceStart: ymd(a.serviceStart), serviceEnd: ymd(a.serviceEnd),
        amount: new Decimal(String(a.taxable)).toFixed(2), order: { id: a.salesOrder.id, number: a.salesOrder.number, status: a.salesOrder.status },
      })),
    };
  }

  /** What adding licences on a date would bill, line by line, before any order exists. */
  async preview(orderId: string, items: AddOnItem[], effectiveDate: string) {
    const { order, lines } = await this.forOrder(orderId);
    if (!COUNTED_STATUSES.includes(order.status)) throw AppError.unprocessable('ORDER_NOT_CONFIRMED', 'Licences can be added once the order is confirmed');
    return this.db.tx(async (tx) => {
      const out = [];
      for (const it of items) {
        const pos = lines.find((l) => l.lineId === it.lineId);
        if (!pos) throw AppError.badRequest('VALIDATION_FAILED', 'That line is not a licence on this order', [{ path: 'items', message: 'Unknown line' }]);
        const priced = await this.priceAddOn(tx, { parentLineId: it.lineId, quantity: it.quantity, serviceStart: effectiveDate, isNew: true }, effectiveDate, order.accountId)
          .catch((e: unknown) => {
            if (e instanceof LineProblem) throw AppError.badRequest('VALIDATION_FAILED', e.message, [{ path: e.field === 'serviceStart' ? 'effectiveDate' : 'items', message: e.message }]);
            throw e;
          });
        out.push({
          lineId: it.lineId, description: pos.description, product: pos.product?.name ?? pos.description,
          currentQuantity: pos.current, addQuantity: it.quantity, newQuantity: new Decimal(pos.current).plus(it.quantity).toFixed(3),
          unitPrice: pos.unitPrice, billingFrequency: pos.billingFrequency, termEnd: pos.termEnd, ...priced.prorata,
        });
      }
      return { effectiveDate, items: out };
    });
  }

  /** An "Add-on" sales order for the chosen lines; confirm straight away when asked. */
  async createAddOn(orderId: string, body: AddOnBody) {
    await this.access.assertCan('SALES_ORDER', 'create');
    const { order, lines } = await this.forOrder(orderId);
    if (!COUNTED_STATUSES.includes(order.status)) throw AppError.unprocessable('ORDER_NOT_CONFIRMED', 'Licences can be added once the order is confirmed');
    for (const it of body.items) {
      if (!lines.some((l) => l.lineId === it.lineId)) throw AppError.badRequest('VALIDATION_FAILED', 'That line is not a licence on this order', [{ path: 'items', message: 'Unknown line' }]);
    }
    const root = await this.records.get('SALES_ORDER', order.id);
    const created = await this.records.create('SALES_ORDER', {
      subject: `Add-on licences · ${String(root.number ?? root.subject)}`,
      entityId: root.entityId, accountId: root.accountId, ...(root.contactId ? { contactId: root.contactId } : {}),
      ...(root.customerGstin ? { customerGstin: root.customerGstin } : {}),
      ...(root.billingStateCode ? { billingStateCode: root.billingStateCode } : {}),
      ...(root.shippingStateCode ? { shippingStateCode: root.shippingStateCode } : {}),
      ...(root.dealId ? { dealId: root.dealId } : {}),
      orderDate: todayIst(), orderType: 'Add-on', parentOrderId: root.id,
      // Same category; the add-on runs from its effective date to the original end date.
      ...(root.category ? { category: root.category } : {}),
      ...(root.subscriptionEnd ? { subscriptionStart: body.effectiveDate, subscriptionEnd: root.subscriptionEnd } : {}),
      ...(body.customerPoNumber ? { customerPoNumber: body.customerPoNumber } : {}),
      lines: body.items.map((it) => {
        const pos = lines.find((l) => l.lineId === it.lineId)!;
        return {
          parentLineId: it.lineId, serviceStart: body.effectiveDate, quantity: it.quantity,
          description: `${pos.product?.name ?? pos.description}: ${Number(it.quantity)} more, co-terminous with ${pos.termEnd}`,
          isService: true, unitPrice: pos.unitPrice, taxRate: pos.taxRate,
        };
      }),
    } as Row, { ownerFrom: root.ownerId as string | null });
    if (body.confirm) return this.records.update('SALES_ORDER', created.id as string, { status: 'Confirmed' });
    return created;
  }

  /** Licences ending soon, within the caller's sales order scope (for the dashboard). */
  async renewals(tx: Tx, orderScope: Row, until: Date, take = 8) {
    const where = {
      parentLineId: null, termEnd: { not: null, lte: until },
      salesOrder: { ...orderScope, deletedAt: null, status: { in: COUNTED_STATUSES }, orderType: { not: 'Add-on' } },
    };
    const [count, rows] = await Promise.all([
      tx.salesOrderLine.count({ where }),
      tx.salesOrderLine.findMany({
        where,
        include: {
          product: { select: { id: true, name: true, billingFrequency: true } },
          salesOrder: { select: { id: true, number: true, account: { select: { id: true, name: true } } } },
          addOnLines: { include: { salesOrder: { select: { id: true, number: true, status: true, deletedAt: true } } } },
        },
        orderBy: { termEnd: 'asc' }, take,
      }),
    ]);
    const today = Date.parse(todayIst());
    return {
      count,
      items: rows.map((l) => {
        const p = this.position(l);
        return {
          lineId: l.id, product: l.product, description: l.description, order: { id: l.salesOrder.id, number: l.salesOrder.number },
          account: l.salesOrder.account, quantity: p.current, unitPrice: p.unitPrice, termEnd: p.termEnd,
          daysLeft: Math.round((l.termEnd!.getTime() - today) / 86_400_000),
        };
      }),
    };
  }
}

/** A problem with one add-on line; the documents service turns it into a field error on that line. */
export class LineProblem extends Error {
  constructor(readonly field: string, message: string) { super(message); }
}

const AddOnItem = z.object({
  lineId: zUuid,
  quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity'))
    .refine((v) => Number(v) > 0, 'More than 0'),
}).strict();
type AddOnItem = z.infer<typeof AddOnItem>;
const PreviewBody = z.object({ items: z.array(AddOnItem).min(1).max(50), effectiveDate: zDate }).strict();
const AddOnBody = PreviewBody.extend({
  customerPoNumber: z.string().trim().max(50).optional(),
  /** Confirm straight away, so the licences count now. */
  confirm: z.boolean().optional(),
}).strict();
type AddOnBody = z.infer<typeof AddOnBody>;

@Controller('sales-orders/:id')
export class LicencesController {
  constructor(private readonly licences: LicencesService) {}

  @Get('licences')
  @RequirePermission('SALES_ORDER', 'view')
  forOrder(@Param('id', ParseUUIDPipe) id: string) {
    return this.licences.forOrder(id);
  }

  @Post('add-on/preview')
  @HttpCode(200)
  @RequirePermission('SALES_ORDER', 'view')
  preview(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PreviewBody)) body: z.infer<typeof PreviewBody>) {
    return this.licences.preview(id, body.items, body.effectiveDate);
  }

  @Post('add-on')
  @RequirePermission('SALES_ORDER', 'create')
  addOn(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AddOnBody)) body: AddOnBody) {
    return this.licences.createAddOn(id, body);
  }
}

