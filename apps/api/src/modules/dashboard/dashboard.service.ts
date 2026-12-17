import { Controller, Get, Injectable } from '@nestjs/common';
import { Decimal } from '@crm/money';
import { AccessService } from '../../core/access/access.service';
import type { ModuleName } from '../../core/access/catalog';
import { DatabaseService } from '../../core/database/database.service';
import { InventoryService } from '../inventory/inventory.service';
import { todayIst } from '../documents/documents.service';

const OWNED = { ownerField: 'ownerId', ownerRelation: 'owner', territoryField: 'territoryId' };
const money = (v: unknown) => new Decimal(v == null ? 0 : String(v)).toFixed(2);

/** First day of the IST month containing `day`, and the first day of the next month (both UTC dates). */
function monthBounds(day: string) {
  const [y, m] = day.split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 1)) };
}

/**
 * Home-page summary. Every block is computed only when the caller may view that module, and only over the
 * records the caller's sharing scope reaches, so the numbers always agree with the list views.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly inventory: InventoryService,
  ) {}

  private async scope(module: ModuleName) {
    if (!(await this.access.can(module, 'view'))) return null;
    return { deletedAt: null, ...(await this.access.scopeWhere(module, 'view', OWNED)) } as Record<string, unknown>;
  }

  async summary() {
    const today = todayIst();
    const { from, to } = monthBounds(today);
    const in90 = new Date(Date.parse(today) + 90 * 86400_000);
    const [leadW, dealW, quoteW, invW, subW] = await Promise.all(
      (['LEAD', 'DEAL', 'QUOTE', 'INVOICE', 'SUBSCRIPTION'] as const).map((m) => this.scope(m)),
    );
    const canInventory = await this.access.can('INVENTORY', 'view');

    const out = await this.db.tx(async (tx) => {
      const r: Record<string, unknown> = { today, month: today.slice(0, 7) };

      if (leadW) {
        const byStatus = await tx.lead.groupBy({ by: ['leadStatus'], where: leadW, _count: { _all: true } });
        r.leads = {
          total: byStatus.reduce((a, s) => a + s._count._all, 0),
          newThisMonth: await tx.lead.count({ where: { ...leadW, createdAt: { gte: from, lt: to } } }),
          byStatus: byStatus.map((s) => ({ status: s.leadStatus, count: s._count._all })).sort((a, b) => b.count - a.count),
        };
      }

      if (dealW) {
        const pipeline = (await tx.pipeline.findFirst({ where: { isDefault: true }, include: { stages: { orderBy: { sortOrder: 'asc' } } } }))
          ?? (await tx.pipeline.findFirst({ orderBy: { sortOrder: 'asc' }, include: { stages: { orderBy: { sortOrder: 'asc' } } } }));
        const grouped = await tx.deal.groupBy({ by: ['stageId'], where: dealW, _count: { _all: true }, _sum: { amount: true } });
        const g = new Map(grouped.map((x) => [x.stageId, x]));
        const open = { ...dealW, stage: { kind: 'OPEN' } };
        const won = { ...dealW, stage: { kind: 'WON' } };
        const openAgg = await tx.deal.aggregate({ where: open, _count: { _all: true }, _sum: { amount: true } });
        const wonMonth = await tx.deal.aggregate({
          where: { ...won, OR: [{ closingDate: { gte: from, lt: to } }, { closingDate: null, updatedAt: { gte: from, lt: to } }] },
          _count: { _all: true }, _sum: { amount: true },
        });
        const closingSoon = await tx.deal.findMany({
          where: { ...open, closingDate: { gte: new Date(Date.parse(today)), lt: new Date(Date.parse(today) + 30 * 86400_000) } },
          select: { id: true, name: true, amount: true, closingDate: true, stage: { select: { name: true } }, account: { select: { id: true, name: true } } },
          orderBy: { closingDate: 'asc' }, take: 6,
        });
        r.deals = {
          openCount: openAgg._count._all,
          openValue: money(openAgg._sum.amount),
          wonThisMonth: { count: wonMonth._count._all, value: money(wonMonth._sum.amount) },
          pipeline: pipeline && {
            id: pipeline.id, name: pipeline.name,
            stages: pipeline.stages.map((s) => ({
              id: s.id, name: s.name, kind: s.kind, count: g.get(s.id)?._count._all ?? 0, value: money(g.get(s.id)?._sum.amount),
            })),
          },
          closingSoon: closingSoon.map((d) => ({ ...d, amount: d.amount && money(d.amount), closingDate: d.closingDate?.toISOString().slice(0, 10) })),
        };
      }

      if (quoteW) {
        const pending = await tx.quote.aggregate({ where: { ...quoteW, status: { in: ['Draft', 'Sent'] } }, _count: { _all: true }, _sum: { grandTotal: true } });
        r.quotes = { pendingCount: pending._count._all, pendingValue: money(pending._sum.grandTotal) };
      }

      if (invW) {
        const issued = await tx.invoice.aggregate({
          where: { ...invW, status: 'Issued', invoiceDate: { gte: from, lt: to } }, _count: { _all: true }, _sum: { grandTotal: true },
        });
        const months: { month: string; value: string; count: number }[] = [];
        for (let i = 5; i >= 0; i--) {
          const [y, m] = today.split('-').map(Number);
          const a = new Date(Date.UTC(y, m - 1 - i, 1));
          const b = new Date(Date.UTC(y, m - i, 1));
          const agg = await tx.invoice.aggregate({ where: { ...invW, status: 'Issued', invoiceDate: { gte: a, lt: b } }, _count: { _all: true }, _sum: { grandTotal: true } });
          months.push({ month: a.toISOString().slice(0, 7), value: money(agg._sum.grandTotal), count: agg._count._all });
        }
        r.invoices = {
          issuedThisMonth: { count: issued._count._all, value: money(issued._sum.grandTotal) },
          drafts: await tx.invoice.count({ where: { ...invW, status: 'Draft' } }),
          byMonth: months,
        };
      }

      if (subW) {
        const active = { ...subW, status: 'Active' };
        const renewals = await tx.subscription.findMany({
          where: { ...active, termEnd: { lte: in90 } },
          select: {
            id: true, name: true, termEnd: true, quantity: true, unitPrice: true, autoRenew: true,
            account: { select: { id: true, name: true } }, product: { select: { id: true, name: true } },
          },
          orderBy: { termEnd: 'asc' }, take: 8,
        });
        r.subscriptions = {
          active: await tx.subscription.count({ where: active }),
          billingDue: await tx.subscription.count({ where: { ...active, nextBillingDate: { lte: new Date(Date.parse(today)) } } }),
          renewalsDue90: await tx.subscription.count({ where: { ...active, termEnd: { lte: in90 } } }),
          renewals: renewals.map((s) => ({
            ...s, termEnd: s.termEnd.toISOString().slice(0, 10), quantity: Number(s.quantity), unitPrice: money(s.unitPrice),
            daysLeft: Math.round((s.termEnd.getTime() - Date.parse(today)) / 86400_000),
          })),
        };
      }

      const [entities, products, users, accounts] = await Promise.all([
        tx.issuingEntity.count(), tx.product.count({ where: { deletedAt: null } }), tx.user.count({ where: { status: 'ACTIVE' } }), tx.account.count({ where: { deletedAt: null } }),
      ]);
      r.setup = { issuingEntities: entities, products, users, accounts };
      return r;
    });

    if (canInventory) {
      const levels = await this.inventory.levels({});
      out.inventory = {
        ...(await this.inventory.summary()),
        lowStockItems: levels.filter((l) => l.low).slice(0, 6),
      };
    }
    return out;
  }
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  summary() {
    return this.dashboard.summary();
  }
}
