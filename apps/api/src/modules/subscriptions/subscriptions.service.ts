import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, type OnModuleInit } from '@nestjs/common';
import { addDays, compareDates } from '@crm/prorata';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequirePermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { serialize, type FieldDef } from '../../core/records/fields';
import { moduleDef, type WriteContext } from '../../core/records/module-def';
import { RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import { allPeriods, billLine, periodAt, periodContaining, type Schedule } from './schedule';

type Row = Record<string, unknown>;
const ymd = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const asDate = (v: string) => new Date(`${v}T00:00:00Z`);
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');

/** Changing these after the start would re-price periods already billed: add licences or renew instead. */
const FIXED_AFTER_START = ['quantity', 'unitPrice', 'termStart', 'billingFrequency', 'discountPercent', 'taxRate'];

const CHANGE_FIELDS: FieldDef[] = [
  ...['qtyBefore', 'qtyChange', 'qtyAfter'].map((name): FieldDef => ({ name, label: name, type: 'quantity', section: '' })),
  ...['unitPrice', 'amount'].map((name): FieldDef => ({ name, label: name, type: 'currency', section: '' })),
  { name: 'effectiveDate', label: 'effectiveDate', type: 'date', section: '' },
];

const scheduleOf = (s: { termStart: Date; termEnd: Date; billingFrequency: string }): Schedule => ({
  termStart: ymd(s.termStart)!, termEnd: ymd(s.termEnd)!, billingFrequency: s.billingFrequency,
});

/**
 * Licences and AMCs. A confirmed sales order with recurring products starts a subscription per line;
 * an add-on order (same price, pro rata to the end of the current billing period, so it co-terminates
 * with the licence) adds licences when confirmed; the billing run invoices each following period.
 */
@Injectable()
export class SubscriptionsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
  ) {}

  onModuleInit(): void {
    moduleDef('SUBSCRIPTION')!.hooks = {
      beforeWrite: (ctx) => this.prepare(ctx),
      detail: (tx, row) => this.detail(tx, row),
    };
  }

  /** New subscriptions start their first period; later edits cannot re-price what was billed. */
  private async prepare(ctx: WriteContext): Promise<void> {
    const { input, existing, data } = ctx;
    if (existing) {
      const changed = FIXED_AFTER_START.filter((k) => k in input).filter((k) => {
        const before = existing[k];
        const b = before instanceof Date ? ymd(before) : before === null || before === undefined ? null : String(before);
        const after = input[k] === null || input[k] === undefined ? null : String(input[k]);
        return k === 'unitPrice' || k === 'discountPercent' || k === 'taxRate' || k === 'quantity'
          ? Number(b) !== Number(after) : b !== after;
      });
      if (changed.length) {
        throw AppError.conflict('SUBSCRIPTION_TERMS_FIXED',
          'Licences, price and billing terms are fixed after the start. Add licences with an add-on order, or renew', { fields: changed });
      }
      if ('termEnd' in input) {
        const end = input.termEnd as string;
        if (compareDates(end, ymd(existing.currentPeriodEnd)!) < 0) {
          throw AppError.badRequest('VALIDATION_FAILED', 'The end date cannot be before the end of the period already billed', [{ path: 'termEnd', message: 'Too early' }]);
        }
        const s: Schedule = { termStart: ymd(existing.termStart)!, termEnd: end, billingFrequency: existing.billingFrequency as string };
        const next = addDays(ymd(existing.currentPeriodEnd)!, 1);
        data.nextBillingDate = periodContaining(s, next) ? asDate(next) : null;
      }
      return;
    }
    const s: Schedule = { termStart: input.termStart as string, termEnd: input.termEnd as string, billingFrequency: input.billingFrequency as string };
    if (compareDates(s.termEnd, s.termStart) <= 0) {
      throw AppError.badRequest('VALIDATION_FAILED', 'The licence must end after it starts', [{ path: 'termEnd', message: 'Must be after the start date' }]);
    }
    if (!(Number(input.quantity) > 0)) throw AppError.badRequest('VALIDATION_FAILED', 'Licences must be more than 0', [{ path: 'quantity', message: 'More than 0' }]);
    const first = periodAt(s, 0)!;
    const second = periodAt(s, 1);
    Object.assign(data, {
      currentPeriodStart: asDate(first.start), currentPeriodEnd: asDate(first.end),
      nextBillingDate: second ? asDate(second.start) : null,
    });
  }

  private async detail(tx: Tx, row: Row): Promise<Row> {
    const id = row.id as string;
    const [changes, runs] = await Promise.all([
      tx.subscriptionChange.findMany({ where: { subscriptionId: id }, orderBy: { createdAt: 'asc' } }),
      tx.subscriptionBillingRun.findMany({ where: { subscriptionId: id }, orderBy: { periodStart: 'asc' } }),
    ]);
    const orderIds = [...new Set(changes.map((c) => c.salesOrderId).filter((v): v is string => !!v))];
    const invoiceIds = runs.map((r) => r.invoiceId);
    const [orders, invoices] = await Promise.all([
      tx.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, number: true, orderType: true, status: true } }),
      tx.invoice.findMany({ where: { id: { in: invoiceIds } }, select: { id: true, number: true, status: true } }),
    ]);
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const invoiceById = new Map(invoices.map((i) => [i.id, i]));
    const s = scheduleOf(row as unknown as { termStart: Date; termEnd: Date; billingFrequency: string });
    const current = ymd(row.currentPeriodStart)!;
    const runByStart = new Map(runs.map((r) => [ymd(r.periodStart)!, r]));
    const schedule = allPeriods(s).slice(0, 120).map((p) => {
      const run = runByStart.get(p.start);
      const invoice = run ? invoiceById.get(run.invoiceId) : undefined;
      return {
        ...p,
        state: compareDates(p.start, current) < 0 ? 'Billed' : p.start === current ? 'Current' : 'Upcoming',
        invoice: invoice ? { id: invoice.id, number: invoice.number, status: invoice.status } : null,
      };
    });
    return {
      changes: changes.map((c) => {
        const { tenantId: _t, ...rest } = serialize(CHANGE_FIELDS, c as unknown as Row);
        return { ...rest, salesOrder: c.salesOrderId ? orderById.get(c.salesOrderId) ?? null : null };
      }),
      schedule,
    };
  }

  /** Runs when a sales order becomes Confirmed (in its transaction). */
  async applyOrder(tx: Tx, orderId: string): Promise<void> {
    const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { account: { select: { name: true } } } });
    const lines = await tx.salesOrderLine.findMany({ where: { salesOrderId: orderId }, include: { product: true }, orderBy: { sortOrder: 'asc' } });
    const done = new Set((await tx.subscriptionChange.findMany({ where: { salesOrderId: orderId }, select: { subscriptionId: true } })).map((c) => c.subscriptionId));
    const p = RequestContext.principal();

    for (const l of lines) {
      if (l.subscriptionId) {
        // Add-on (or an order line for an existing licence): add the licences once.
        if (order.orderType !== 'Add-on' || done.has(l.subscriptionId)) continue;
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id: l.subscriptionId } });
        const after = sub.quantity.plus(l.quantity);
        await tx.subscription.update({ where: { id: sub.id }, data: { quantity: after, version: { increment: 1 } } });
        await tx.subscriptionChange.create({
          data: {
            tenantId: p.tenantId, subscriptionId: sub.id, kind: 'ADD', effectiveDate: l.serviceStart ?? order.orderDate,
            qtyBefore: sub.quantity, qtyChange: l.quantity, qtyAfter: after, unitPrice: l.unitPrice, amount: l.taxable,
            prorata: l.prorata ?? Prisma.DbNull, salesOrderId: orderId, createdBy: p.userId,
          },
        });
        done.add(sub.id);
        continue;
      }
      if (l.product?.billingType !== 'Recurring' || !l.serviceStart || !l.termEnd) continue;
      const s: Schedule = { termStart: ymd(l.serviceStart)!, termEnd: ymd(l.termEnd)!, billingFrequency: l.product.billingFrequency ?? 'Yearly' };
      const first = periodAt(s, 0)!;
      const second = periodAt(s, 1);
      const sub = await tx.subscription.create({
        data: {
          tenantId: p.tenantId, name: `${l.product.name} · ${order.account.name}`, status: 'Active',
          accountId: order.accountId, contactId: order.contactId, entityId: order.entityId, productId: l.product.id, salesOrderId: orderId,
          quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRate: l.taxRate, hsnSac: l.hsnSac,
          billingFrequency: s.billingFrequency, termStart: l.serviceStart, termEnd: l.termEnd,
          currentPeriodStart: asDate(first.start), currentPeriodEnd: asDate(first.end), nextBillingDate: second ? asDate(second.start) : null,
          reductionPolicy: l.product.reductionPolicy, ownerId: order.ownerId, territoryId: order.territoryId, createdBy: p.userId,
        },
      });
      await tx.salesOrderLine.update({ where: { id: l.id }, data: { subscriptionId: sub.id } });
      await tx.subscriptionChange.create({
        data: {
          tenantId: p.tenantId, subscriptionId: sub.id, kind: 'NEW', effectiveDate: l.serviceStart, qtyBefore: 0, qtyChange: l.quantity,
          qtyAfter: l.quantity, unitPrice: l.unitPrice, amount: l.taxable, salesOrderId: orderId, createdBy: p.userId,
        },
      });
    }
  }

  /** What adding licences on a date would bill, line by line, before any order exists. */
  async preview(items: AddOnItem[], effectiveDate: string) {
    return this.db.tx(async (tx) => {
      const out = [];
      for (const it of items) {
        const sub = await this.visibleActive(tx, it.subscriptionId);
        const s = scheduleOf(sub);
        const b = billLine(s, effectiveDate, sub.unitPrice.toFixed(2), it.quantity);
        if (!b) throw AppError.unprocessable('SERVICE_OUTSIDE_TERM', `${effectiveDate} is outside the licence term (${s.termStart} to ${s.termEnd})`);
        const later = allPeriods(s).filter((p) => compareDates(p.start, b.periodEnd) > 0).length;
        out.push({
          subscriptionId: sub.id, name: sub.name, product: sub.product.name, currentQuantity: sub.quantity.toFixed(3),
          addQuantity: it.quantity, newQuantity: sub.quantity.plus(it.quantity).toFixed(3),
          unitPrice: sub.unitPrice.toFixed(2), billingFrequency: sub.billingFrequency, termEnd: s.termEnd,
          ...b, laterPeriods: later,
        });
      }
      return { effectiveDate, items: out };
    });
  }

  /**
   * Add-on order: same price as the licence, from the effective date to the end of the current billing
   * period. Confirming it adds the licences; the next period invoices the new total.
   */
  async createAddOn(body: AddOnBody) {
    await this.access.assertCan('SALES_ORDER', 'create');
    return this.db.tx(async (tx) => {
      const subs: Awaited<ReturnType<SubscriptionsService['visibleActive']>>[] = [];
      for (const it of body.items) subs.push(await this.visibleActive(tx, it.subscriptionId));
      const first = subs[0]!;
      if (subs.some((s) => s.accountId !== first.accountId || s.entityId !== first.entityId)) {
        throw AppError.badRequest('VALIDATION_FAILED', 'Add licences for one account and GSTIN per order', [{ path: 'items', message: 'Mixed accounts' }]);
      }
      const parentId = body.salesOrderId ?? first.salesOrderId ?? null;
      const parent = parentId ? await tx.salesOrder.findUnique({ where: { id: parentId } }) : null;
      const order = await this.records.create('SALES_ORDER', {
        subject: `Add-on licences${parent?.number ? ` · ${parent.number}` : ''}`,
        entityId: first.entityId, accountId: first.accountId, contactId: first.contactId ?? undefined,
        orderDate: todayIst(), orderType: 'Add-on', parentOrderId: parent?.id ?? null,
        ...(parent?.customerGstin ? { customerGstin: parent.customerGstin } : {}),
        ...(body.customerPoNumber ? { customerPoNumber: body.customerPoNumber } : {}),
        lines: body.items.map((it, i) => {
          const sub = subs[i]!;
          return {
            productId: sub.productId, subscriptionId: sub.id, serviceStart: body.effectiveDate,
            description: `${sub.product.name}: add ${it.quantity} (co-terminus with ${ymd(sub.termEnd)})`,
            hsnSac: sub.hsnSac, isService: true, quantity: it.quantity, unit: sub.product.unit,
            unitPrice: sub.unitPrice.toFixed(2), discountPercent: sub.discountPercent.toFixed(2), taxRate: sub.taxRate.toFixed(2),
          };
        }),
      });
      if (body.confirm) return this.records.update('SALES_ORDER', order.id as string, { status: 'Confirmed' });
      return order;
    });
  }

  /** Invoice the next billing period of one subscription (draft invoice). Safe to repeat. */
  async billNext(id: string) {
    await this.access.assertCan('INVOICE', 'create');
    return this.db.tx(async (tx) => {
      const sub = await tx.subscription.findUniqueOrThrow({ where: { id: (await this.findEditable(id)).id }, include: { product: true } });
      if (sub.status !== 'Active') throw AppError.unprocessable('SUBSCRIPTION_NOT_ACTIVE', `${sub.name} is ${sub.status.toLowerCase()}`);
      if (!sub.nextBillingDate) throw AppError.unprocessable('FULLY_BILLED', 'Every period of this licence term is already invoiced; renew it to bill more');
      const s = scheduleOf(sub);
      const period = periodContaining(s, ymd(sub.nextBillingDate)!)!;
      const existing = await tx.subscriptionBillingRun.findUnique({ where: { subscriptionId_periodStart: { subscriptionId: sub.id, periodStart: asDate(period.start) } } });
      if (existing) return this.records.get('INVOICE', existing.invoiceId);
      const invoice = await this.records.create('INVOICE', {
        subject: `${sub.name}: ${period.start} to ${period.end}`,
        entityId: sub.entityId, accountId: sub.accountId, contactId: sub.contactId ?? undefined, invoiceDate: todayIst(),
        lines: [{
          productId: sub.productId, subscriptionId: sub.id, serviceStart: period.start,
          description: `${sub.product.name} (${period.start} to ${period.end})`, hsnSac: sub.hsnSac, isService: true,
          quantity: sub.quantity.toFixed(3), unit: sub.product.unit, unitPrice: sub.unitPrice.toFixed(2),
          discountPercent: sub.discountPercent.toFixed(2), taxRate: sub.taxRate.toFixed(2),
        }],
      });
      const p = RequestContext.principal();
      await tx.subscriptionBillingRun.create({
        data: { tenantId: p.tenantId, subscriptionId: sub.id, periodStart: asDate(period.start), periodEnd: asDate(period.end), invoiceId: invoice.id as string },
      });
      const next = periodAt(s, period.index + 1);
      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          currentPeriodStart: asDate(period.start), currentPeriodEnd: asDate(period.end),
          nextBillingDate: next ? asDate(next.start) : null, version: { increment: 1 },
        },
      });
      return invoice;
    });
  }

  /** Billing run: draft invoices for every active subscription whose next period starts on or before asOf. */
  async billDue(asOf: string) {
    const due = await this.db.tx((tx) => tx.subscription.findMany({
      where: { status: 'Active', deletedAt: null, nextBillingDate: { lte: asDate(asOf) } },
      select: { id: true }, orderBy: { nextBillingDate: 'asc' }, take: 500,
    }));
    const results: { subscriptionId: string; invoiceId?: string; error?: string }[] = [];
    for (const { id } of due) {
      try {
        if (!(await this.records.isVisible('SUBSCRIPTION', id))) continue;
        const inv = await this.billNext(id);
        results.push({ subscriptionId: id, invoiceId: inv.id as string });
      } catch (e) {
        results.push({ subscriptionId: id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { asOf, invoiced: results.filter((r) => r.invoiceId).length, results };
  }

  /** Subscriptions that a sales order started, for its "Add licences" dialog. */
  async forOrder(salesOrderId: string) {
    await this.records.get('SALES_ORDER', salesOrderId);
    const list = await this.records.list('SUBSCRIPTION', {
      limit: 100, filter: [{ field: 'salesOrderId', op: 'eq', value: salesOrderId }],
    } as never);
    return list.items;
  }

  private async findEditable(id: string) {
    return this.records.findVisible(this.records.def('SUBSCRIPTION'), id, 'view') as Promise<{ id: string }>;
  }

  private async visibleActive(tx: Tx, id: string) {
    if (!(await this.records.isVisible('SUBSCRIPTION', id))) throw AppError.notFound('Subscription not found');
    const sub = await tx.subscription.findUniqueOrThrow({ where: { id }, include: { product: true } });
    if (sub.status !== 'Active') throw AppError.unprocessable('SUBSCRIPTION_NOT_ACTIVE', `${sub.name} is ${sub.status.toLowerCase()}`);
    return sub;
  }
}

const AddOnItem = z.object({
  subscriptionId: zUuid,
  quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity'))
    .refine((v) => Number(v) > 0, 'More than 0'),
}).strict();
type AddOnItem = z.infer<typeof AddOnItem>;
const PreviewBody = z.object({ items: z.array(AddOnItem).min(1).max(50), effectiveDate: zDate }).strict();
const AddOnBody = PreviewBody.extend({
  salesOrderId: zUuid.optional(),
  customerPoNumber: z.string().trim().max(50).optional(),
  /** Confirm straight away (adds the licences now). */
  confirm: z.boolean().optional(),
}).strict();
type AddOnBody = z.infer<typeof AddOnBody>;
const BillRunBody = z.object({ asOf: zDate.optional() }).strict();

@Controller()
export class SubscriptionsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Post('subscriptions/add-on/preview')
  @HttpCode(200)
  @RequirePermission('SUBSCRIPTION', 'view')
  preview(@Body(new ZodPipe(PreviewBody)) body: z.infer<typeof PreviewBody>) {
    return this.subs.preview(body.items, body.effectiveDate);
  }

  @Post('subscriptions/add-on')
  @RequirePermission('SUBSCRIPTION', 'view')
  addOn(@Body(new ZodPipe(AddOnBody)) body: AddOnBody) {
    return this.subs.createAddOn(body);
  }

  @Post('subscriptions/billing-run')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'create')
  billingRun(@Body(new ZodPipe(BillRunBody)) body: z.infer<typeof BillRunBody>) {
    return this.subs.billDue(body.asOf ?? todayIst());
  }

  @Post('subscriptions/:id/bill-next')
  @RequirePermission('SUBSCRIPTION', 'view')
  billNext(@Param('id', ParseUUIDPipe) id: string) {
    return this.subs.billNext(id);
  }

  @Get('sales-orders/:id/subscriptions')
  @RequirePermission('SALES_ORDER', 'view')
  forOrder(@Param('id', ParseUUIDPipe) id: string) {
    return this.subs.forOrder(id);
  }
}
