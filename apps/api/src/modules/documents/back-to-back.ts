import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Decimal } from '@crm/money';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequirePermission } from '../../core/access/decorators';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import { todayIst } from './documents.service';

type Row = Record<string, unknown>;

/** Where a suggestion came from, so the form can say why it picked a vendor or a price. */
export type VendorSource = 'PREFERRED' | 'LAST_PURCHASE';
export type PriceSource = 'LAST_PURCHASE' | 'PURCHASE_PRICE';

export interface PlanLine {
  lineId: string;
  productId: string | null;
  product: string | null;
  description: string;
  unit: string | null;
  isService: boolean;
  quantity: string;
  /** Already on purchase orders that are not cancelled. */
  ordered: string;
  remaining: string;
  /** Sale price per unit after the line discount, for the margin. */
  salePrice: string;
  vendor: { id: string; name: string; source: VendorSource } | null;
  /** The last price paid per vendor for this product, newest vendor first. */
  vendorPrices: { vendorId: string; vendorName: string; unitPrice: string; poNumber: string | null; poDate: string }[];
  purchasePrice: string | null;
}

const qty = (v: unknown) => new Decimal(String(v ?? 0));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export const CreateBody = z.object({
  orders: z.array(z.object({
    vendorId: zUuid,
    expectedDelivery: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD').optional(),
    lines: z.array(z.object({
      lineId: zUuid,
      quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity with up to 3 decimals'))
        .refine((v) => Number(v) > 0, 'Quantity must be more than 0'),
      unitPrice: z.preprocess((v) => (typeof v === 'number' ? v.toFixed(2) : v), z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use an amount like 1500 or 1500.50')),
    }).strict()).min(1, 'Choose at least one line').max(200),
  }).strict()).min(1, 'Choose at least one vendor').max(20),
}).strict();
export type CreateInput = z.infer<typeof CreateBody>;

/**
 * Back-to-back buying from a sales order: what is left to buy per line, the vendor and price to buy at, and one
 * purchase order per vendor. Lines remember the order line they buy for, so nothing is bought twice.
 */
@Injectable()
export class BackToBackService {
  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly access: AccessService,
  ) {}

  async plan(salesOrderId: string): Promise<{ salesOrder: { id: string; number: string | null; subject: string }; lines: PlanLine[] }> {
    await this.access.assertCan('PURCHASE_ORDER', 'create');
    const so = await this.records.get('SALES_ORDER', salesOrderId);
    const lines = (so.lines as Row[]) ?? [];
    const ids = lines.map((l) => l.id as string);
    const productIds = [...new Set(lines.map((l) => l.productId as string | null).filter((p): p is string => !!p))];

    const { ordered, products, history } = await this.db.tx(async (tx) => {
      const orderedRows = await tx.purchaseOrderLine.groupBy({
        by: ['salesOrderLineId'],
        where: { salesOrderLineId: { in: ids }, purchaseOrder: { deletedAt: null, status: { not: 'Cancelled' } } },
        _sum: { quantity: true },
      });
      const products = await tx.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, name: true, purchasePrice: true, preferredVendorId: true, preferredVendor: { select: { id: true, name: true } } },
      });
      // Every past purchase of these products, newest first: the latest price per vendor wins.
      const history = await tx.purchaseOrderLine.findMany({
        where: { productId: { in: productIds }, purchaseOrder: { deletedAt: null, status: { not: 'Cancelled' } } },
        select: {
          productId: true, unitPrice: true, discountPercent: true,
          purchaseOrder: { select: { number: true, poDate: true, createdAt: true, vendor: { select: { id: true, name: true } } } },
        },
        orderBy: [{ purchaseOrder: { poDate: 'desc' } }, { purchaseOrder: { createdAt: 'desc' } }],
        take: 2000,
      });
      return { ordered: orderedRows, products, history };
    });
    const orderedBy = new Map(ordered.map((r) => [r.salesOrderLineId!, qty(r._sum.quantity)]));
    const productBy = new Map(products.map((p) => [p.id, p]));

    const out: PlanLine[] = lines.map((l) => {
      const p = l.productId ? productBy.get(l.productId as string) : undefined;
      const prices = new Map<string, PlanLine['vendorPrices'][number]>();
      for (const h of history) {
        if (h.productId !== l.productId || prices.has(h.purchaseOrder.vendor.id)) continue;
        const net = new Decimal(h.unitPrice.toString()).times(new Decimal(100).minus(h.discountPercent.toString())).div(100);
        prices.set(h.purchaseOrder.vendor.id, {
          vendorId: h.purchaseOrder.vendor.id, vendorName: h.purchaseOrder.vendor.name, unitPrice: net.toFixed(2),
          poNumber: h.purchaseOrder.number, poDate: ymd(h.purchaseOrder.poDate),
        });
      }
      const vendorPrices = [...prices.values()];
      const vendor = p?.preferredVendor
        ? { id: p.preferredVendor.id, name: p.preferredVendor.name, source: 'PREFERRED' as const }
        : vendorPrices[0] ? { id: vendorPrices[0].vendorId, name: vendorPrices[0].vendorName, source: 'LAST_PURCHASE' as const } : null;
      const done = orderedBy.get(l.id as string) ?? new Decimal(0);
      const left = Decimal.max(qty(l.quantity).minus(done), 0);
      const sale = qty(l.unitPrice).times(new Decimal(100).minus(String(l.discountPercent ?? 0))).div(100);
      return {
        lineId: l.id as string, productId: (l.productId as string | null) ?? null, product: p?.name ?? null,
        description: l.description as string, unit: (l.unit as string | null) ?? null, isService: !!l.isService,
        quantity: qty(l.quantity).toString(), ordered: done.toString(), remaining: left.toString(),
        salePrice: sale.toFixed(2), vendor, vendorPrices, purchasePrice: p?.purchasePrice?.toFixed(2) ?? null,
      };
    });
    return { salesOrder: { id: so.id as string, number: (so.number as string | null) ?? null, subject: so.subject as string }, lines: out };
  }

  /** One draft purchase order per vendor. Everything is checked before the first one is made. */
  async create(salesOrderId: string, input: CreateInput): Promise<{ id: string; number: string | null; vendorId: string }[]> {
    const { salesOrder, lines } = await this.plan(salesOrderId);
    const byId = new Map(lines.map((l) => [l.lineId, l]));
    const asked = new Map<string, Decimal>();
    const vendors = new Set<string>();
    input.orders.forEach((o, oi) => {
      if (vendors.has(o.vendorId)) throw AppError.badRequest('VALIDATION_FAILED', 'Each vendor gets one purchase order', [{ path: `orders.${oi}.vendorId`, message: 'This vendor is chosen twice' }]);
      vendors.add(o.vendorId);
      o.lines.forEach((l, li) => {
        if (!byId.has(l.lineId)) throw AppError.badRequest('VALIDATION_FAILED', 'Not a line of this sales order', [{ path: `orders.${oi}.lines.${li}.lineId`, message: 'Not a line of this sales order' }]);
        asked.set(l.lineId, (asked.get(l.lineId) ?? new Decimal(0)).plus(l.quantity));
      });
    });
    for (const [lineId, q] of asked) {
      const l = byId.get(lineId)!;
      if (q.greaterThan(l.remaining)) {
        throw AppError.badRequest('VALIDATION_FAILED', `${l.product ?? l.description}: only ${l.remaining} left to buy`, [{ path: `lines.${lineId}`, message: `Only ${l.remaining} left to buy` }]);
      }
    }
    for (const [oi, o] of input.orders.entries()) {
      if (!(await this.records.isVisible('VENDOR', o.vendorId))) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown vendor', [{ path: `orders.${oi}.vendorId`, message: 'Unknown vendor' }]);
    }

    const so = await this.records.get('SALES_ORDER', salesOrderId);
    const soLines = new Map(((so.lines as Row[]) ?? []).map((l) => [l.id as string, l]));
    const made: { id: string; number: string | null; vendorId: string }[] = [];
    for (const o of input.orders) {
      const po = await this.records.create('PURCHASE_ORDER', {
        subject: `For ${salesOrder.number ?? salesOrder.subject}`,
        entityId: so.entityId, vendorId: o.vendorId, salesOrderId, poDate: todayIst(),
        ...(o.expectedDelivery ? { expectedDelivery: o.expectedDelivery } : {}),
        lines: o.lines.map((l) => {
          const s = soLines.get(l.lineId)!;
          return {
            productId: s.productId ?? null, description: s.description, hsnSac: s.hsnSac ?? null, isService: s.isService,
            quantity: l.quantity, unit: s.unit ?? null, unitPrice: l.unitPrice, discountPercent: '0', taxRate: s.taxRate,
            salesOrderLineId: l.lineId,
          };
        }),
      }, { ownerFrom: so.ownerId as string | null });
      made.push({ id: po.id as string, number: (po.number as string | null) ?? null, vendorId: o.vendorId });
    }
    return made;
  }
}

@Controller('sales-orders/:id')
export class BackToBackController {
  constructor(private readonly b2b: BackToBackService) {}

  @Get('purchase-plan')
  @RequirePermission('SALES_ORDER', 'view')
  plan(@Param('id', ParseUUIDPipe) id: string) {
    return this.b2b.plan(id);
  }

  @Post('purchase-orders')
  @RequirePermission('SALES_ORDER', 'view')
  create(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreateBody)) body: CreateInput) {
    return this.b2b.create(id, body);
  }
}
