import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { Decimal } from '@crm/money';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { AppError } from '../../core/errors/app-error';
import { isIsoDay, PERIODS, periodRange, type Period } from '../../core/crud/date-range';
import { DatabaseService } from '../../core/database/database.service';
import { ZodPipe } from '../../core/validation/zod';

const OWNED = { ownerField: 'ownerId', ownerRelation: 'owner', territoryField: 'territoryId' };
const ZERO = () => new Decimal(0);
const dec = (v: unknown) => new Decimal(v == null ? 0 : String(v));

export const VendorQuery = z.object({
  period: z.enum(PERIODS).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
}).strict();
export type VendorQuery = z.infer<typeof VendorQuery>;
/** One vendor month by month; vendorId 'none' is the goods with no vendor. */
export const TrendQuery = z.object({ vendorId: z.union([z.string().uuid(), z.literal('none')]), months: z.coerce.number().int().min(1).max(12).default(6) }).strict();

export interface VendorRow {
  vendorId: string | null;
  name: string;
  /** Purchase orders placed in the period (not draft, not cancelled), before GST. */
  purchases: string;
  purchaseOrders: number;
  openPurchaseOrders: number;
  /** Invoiced in the period, before GST, of goods and licences sourced from this vendor. */
  sales: string;
  units: string;
  /** What those sales cost from this vendor; margin = sales − cost. */
  cost: string;
  margin: string;
  marginPercent: string | null;
  /** Some cost came from the product's purchase price, not an actual purchase order. */
  costEstimated: boolean;
  topProducts: { productId: string; name: string; sales: string; units: string }[];
}

interface Acc { name: string; purchases: Decimal; pos: Set<string>; open: Set<string>; sales: Decimal; units: Decimal; cost: Decimal; estimated: boolean; products: Map<string, { name: string; sales: Decimal; units: Decimal }> }

/**
 * Vendor-wise buying and selling. An invoiced line is credited to the vendor it was bought from: through the
 * purchase order lines placed for its sales order line (shared by quantity when several vendors supplied it),
 * else the product's preferred vendor, else "No vendor".
 */
@Injectable()
export class VendorPerformanceService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  private range(q: VendorQuery) {
    if (q.from || q.to) {
      if (!isIsoDay(q.from) || !isIsoDay(q.to) || q.from > q.to) throw AppError.badRequest('VALIDATION_FAILED', 'Choose a from and to date', [{ path: 'from', message: 'Use dates as YYYY-MM-DD, from before to' }]);
      return { from: q.from, to: new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), label: `${q.from} to ${q.to}` };
    }
    const p = (q.period ?? 'thisMonth') as Period;
    return { ...periodRange(p), label: p };
  }

  async report(q: VendorQuery) {
    const canPo = await this.access.can('PURCHASE_ORDER', 'view');
    const canInv = await this.access.can('INVOICE', 'view');
    if (!canPo && !canInv) throw AppError.forbidden('FORBIDDEN', 'You cannot see purchase orders or invoices');
    const poW = canPo ? { deletedAt: null, ...(await this.access.scopeWhere('PURCHASE_ORDER', 'view', OWNED)) } : null;
    const invW = canInv ? { deletedAt: null, ...(await this.access.scopeWhere('INVOICE', 'view', OWNED)) } : null;
    const r = this.range(q);
    const from = new Date(`${r.from}T00:00:00Z`);
    const to = new Date(`${r.to}T00:00:00Z`);

    const rows = new Map<string, Acc>();
    const acc = (id: string | null, name: string): Acc => {
      const k = id ?? '';
      let a = rows.get(k);
      if (!a) rows.set(k, (a = { name, purchases: ZERO(), pos: new Set(), open: new Set(), sales: ZERO(), units: ZERO(), cost: ZERO(), estimated: false, products: new Map() }));
      return a;
    };

    await this.db.tx(async (tx) => {
      if (poW) {
        const lines = await tx.purchaseOrderLine.findMany({
          where: { purchaseOrder: { ...poW, status: { notIn: ['Draft', 'Cancelled'] }, poDate: { gte: from, lt: to } } },
          select: { taxable: true, purchaseOrder: { select: { id: true, status: true, vendor: { select: { id: true, name: true } } } } },
        });
        for (const l of lines) {
          const a = acc(l.purchaseOrder.vendor.id, l.purchaseOrder.vendor.name);
          a.purchases = a.purchases.plus(dec(l.taxable));
          a.pos.add(l.purchaseOrder.id);
          if (['Issued', 'Partially received'].includes(l.purchaseOrder.status)) a.open.add(l.purchaseOrder.id);
        }
      }
      if (invW) {
        const lines = await tx.invoiceLine.findMany({
          where: { productId: { not: null }, invoice: { ...invW, status: { in: ['Issued', 'Paid'] }, invoiceDate: { gte: from, lt: to } } },
          select: {
            orderLineId: true, quantity: true, taxable: true,
            product: { select: { id: true, name: true, purchasePrice: true, preferredVendor: { select: { id: true, name: true } } } },
          },
        });
        const orderLineIds = [...new Set(lines.map((l) => l.orderLineId).filter((x): x is string => !!x))];
        const bought = orderLineIds.length ? await tx.purchaseOrderLine.findMany({
          where: { salesOrderLineId: { in: orderLineIds }, purchaseOrder: { deletedAt: null, status: { not: 'Cancelled' } } },
          select: { salesOrderLineId: true, quantity: true, unitPrice: true, discountPercent: true, purchaseOrder: { select: { vendor: { select: { id: true, name: true } } } } },
        }) : [];
        const sources = new Map<string, typeof bought>();
        for (const b of bought) sources.set(b.salesOrderLineId!, [...(sources.get(b.salesOrderLineId!) ?? []), b]);

        for (const l of lines) {
          const p = l.product!;
          const src = l.orderLineId ? sources.get(l.orderLineId) : undefined;
          const share = (a: Acc, part: Decimal, unitCost: Decimal | null) => {
            const units = dec(l.quantity).times(part);
            const sales = dec(l.taxable).times(part);
            a.sales = a.sales.plus(sales);
            a.units = a.units.plus(units);
            if (unitCost) a.cost = a.cost.plus(unitCost.times(units));
            const pr = a.products.get(p.id) ?? { name: p.name, sales: ZERO(), units: ZERO() };
            pr.sales = pr.sales.plus(sales);
            pr.units = pr.units.plus(units);
            a.products.set(p.id, pr);
          };
          if (src?.length) {
            const total = src.reduce((s, b) => s.plus(dec(b.quantity)), ZERO());
            for (const b of src) {
              const net = dec(b.unitPrice).times(new Decimal(100).minus(dec(b.discountPercent))).div(100);
              share(acc(b.purchaseOrder.vendor.id, b.purchaseOrder.vendor.name), dec(b.quantity).div(total), net);
            }
          } else {
            const a = p.preferredVendor ? acc(p.preferredVendor.id, p.preferredVendor.name) : acc(null, 'No vendor');
            share(a, new Decimal(1), p.purchasePrice ? dec(p.purchasePrice) : null);
            if (p.purchasePrice) a.estimated = true;
          }
        }
      }
    });

    const vendors: VendorRow[] = [...rows.entries()].map(([k, a]) => {
      const margin = a.sales.minus(a.cost);
      return {
        vendorId: k || null, name: a.name,
        purchases: a.purchases.toFixed(2), purchaseOrders: a.pos.size, openPurchaseOrders: a.open.size,
        sales: a.sales.toFixed(2), units: a.units.toDecimalPlaces(3).toString(), cost: a.cost.toFixed(2), margin: margin.toFixed(2),
        marginPercent: a.sales.isZero() ? null : margin.div(a.sales).times(100).toFixed(1), costEstimated: a.estimated,
        topProducts: [...a.products.entries()].map(([productId, x]) => ({ productId, name: x.name, sales: x.sales.toFixed(2), units: x.units.toDecimalPlaces(3).toString() }))
          .sort((x, y) => Number(y.sales) - Number(x.sales)).slice(0, 5),
      };
    }).sort((x, y) => Number(y.sales) - Number(x.sales) || Number(y.purchases) - Number(x.purchases));
    const total = (k: 'purchases' | 'sales' | 'cost' | 'margin') => vendors.reduce((s, v) => s.plus(v[k]), ZERO()).toFixed(2);
    return {
      from: r.from, to: new Date(Date.parse(`${r.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10), period: q.period ?? (q.from ? null : 'thisMonth'),
      sees: { purchases: !!poW, sales: !!invW },
      totals: { purchases: total('purchases'), sales: total('sales'), cost: total('cost'), margin: total('margin') },
      vendors,
    };
  }

  /** The vendor's purchases, sales and margin for each of the last few calendar months (this month last). */
  async trend(q: z.infer<typeof TrendQuery>) {
    const now = new Date(Date.now() + 5.5 * 3600_000);
    const months: { start: string; label: string; purchases: string; sales: string; margin: string; marginPercent: string | null }[] = [];
    for (let i = q.months - 1; i >= 0; i--) {
      const a = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const b = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 0));
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const rep = await this.report({ from: day(a), to: day(b) });
      const v = rep.vendors.find((x) => (x.vendorId ?? 'none') === q.vendorId);
      months.push({
        start: day(a), label: a.toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
        purchases: v?.purchases ?? '0.00', sales: v?.sales ?? '0.00', margin: v?.margin ?? '0.00', marginPercent: v?.marginPercent ?? null,
      });
    }
    return { vendorId: q.vendorId, months };
  }
}

@Controller('reports/vendors')
export class VendorPerformanceController {
  constructor(private readonly svc: VendorPerformanceService) {}

  @Get()
  report(@Query(new ZodPipe(VendorQuery)) q: VendorQuery) {
    return this.svc.report(q);
  }

  @Get('trend')
  trend(@Query(new ZodPipe(TrendQuery)) q: z.infer<typeof TrendQuery>) {
    return this.svc.trend(q);
  }
}
