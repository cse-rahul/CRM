import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, type OnModuleInit } from '@nestjs/common';
import { Prisma, type InvoiceLine, type Subscription, type SubscriptionChange } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { RequirePermission, RequireSystemPermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { zUuid, ZodPipe } from '../../core/validation/zod';
import type { LineSnapshot } from '../defs';
import { BILLING_TERMS, PRICE_FIELDS, termPrice, wholeTermMonths, type BillingTerm } from '../licences/schedule';
import { DocumentsService } from '../documents/documents.service';
import { InventoryService } from '../inventory/inventory.service';
import { QuoteVersionsService } from '../documents/quote-versions';
import { recordEvent } from './events';
import {
  addOnListPrice, addSeatsSnapshot, coTermSnapshot, cycleOf, effectiveStatus, latestListPrice, lineDescription, ProrateError, renewalSnapshot, termOf, todayIst, ymd,
} from './pricing';

const CLOUD_TENANT_SELECT = { id: true, primaryDomain: true, name: true, directoryId: true } as const;
const PRODUCT_SELECT = { id: true, name: true, licencePublisher: true } as const;
/** Microsoft generates the subscription id: letters, digits and dashes (a GUID for CSP). */
const MICROSOFT_ID = /^[A-Za-z0-9-]*$/;
/**
 * Microsoft licences run on a tenant and carry Microsoft's subscription id; other publishers' a licence key or contract id.
 * A subscription without a publisher counts as Microsoft's when it already has a tenant (as every one did before publishers).
 */
export const isMicrosoftSub = (s: { product?: { licencePublisher?: string | null } | null; cloudTenantId?: string | null }) =>
  s.product?.licencePublisher ? s.product.licencePublisher === 'Microsoft' : !!s.cloudTenantId;
/** Microsoft's subscription id, or another publisher's licence key or contract id. */
export const OemBody = z.object({
  oemSubscriptionId: z.string().trim().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9 ._:/#-]*$|^$/, 'Use letters, digits, spaces and - . _ : / #').nullable().optional(),
  cloudTenantId: z.string().uuid().nullable().optional(),
  version: z.number().int().min(1),
}).strict();

type Row = Record<string, unknown>;
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');
const zRequestKey = z.string().trim().min(8).max(100).regex(/^[\w-]+$/, 'Letters, digits, - and _ only');

const UpsellPreviewBody = z.object({
  subscriptionId: zUuid,
  seats: z.number().int('Add whole users').min(1, 'Add at least one user').max(100_000),
  effectiveDate: zDate,
  entityId: zUuid.optional(),
}).strict();
const UpsellBody = UpsellPreviewBody.extend({ requestKey: zRequestKey.optional() }).strict();
const CrossSellPreviewBody = z.object({
  productId: zUuid,
  seats: z.number().int('Use whole users').min(1).max(100_000),
  billingTerm: z.enum(BILLING_TERMS).optional(),
  effectiveDate: zDate,
  /** Align to this subscription of the parent deal: same end date, priced for the days left. */
  alignToSubscriptionId: zUuid.nullable().optional(),
  entityId: zUuid.optional(),
}).strict();
const CrossSellBody = CrossSellPreviewBody.extend({ requestKey: zRequestKey.optional() }).strict();
const RenewBody = z.object({ entityId: zUuid.optional(), requestKey: zRequestKey.optional() }).strict();
const CancelBody = z.object({ reason: z.string().trim().max(500).nullable().optional() }).strict();
const SettingsBody = z.object({ seatApplyOn: z.enum(['INVOICE_ISSUED', 'PAYMENT_CONFIRMED']) }).strict();
type UpsellBody = z.infer<typeof UpsellBody>;
type CrossSellBody = z.infer<typeof CrossSellBody>;

type Kind = 'UPSELL' | 'CROSS_SELL' | 'RENEWAL';
interface Plan { kind: Kind; parent: Row | null; sub: Subscription | null; dealName: string; quote: Row; requestKey?: string }

const money = (v: unknown) => new Prisma.Decimal(String(v ?? 0)).toFixed(2);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Customer subscriptions: licences an account holds, changed only through the SubscriptionChange ledger.
 *
 * - Upsell (add users): a new UPSELL deal and quote v1, co-terminous with the subscription, priced per user for the
 *   days left in the billing period (prorate()). The parent deal is never edited.
 * - Cross-sell: a new CROSS_SELL deal for another product, optionally aligned to a subscription's end date.
 * - Renewal: a RENEWAL deal for every current user at the full cycle price.
 * - Licences reach the subscription when the invoice is issued (or when payment is confirmed, per organisation),
 *   once per invoice line, under a row lock on the subscription.
 */
@Injectable()
export class SubscriptionsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly records: RecordsService,
    private readonly documents: DocumentsService,
    private readonly versions: QuoteVersionsService,
    private readonly inventory: InventoryService,
  ) {}

  /** Microsoft's subscription id and the tenant a subscription runs on, typed in once Microsoft has provisioned it. */
  async setOem(id: string, body: z.infer<typeof OemBody>) {
    await this.access.assertCan('INVOICE', 'edit');
    const sub = await this.db.tx((tx) => tx.subscription.findUnique({ where: { id }, include: { product: { select: PRODUCT_SELECT } } }));
    if (!sub || !(await this.records.isVisible('ACCOUNT', sub.accountId))) throw AppError.notFound('Subscription not found');
    const oem = body.oemSubscriptionId === undefined ? sub.oemSubscriptionId : body.oemSubscriptionId?.trim() || null;
    const microsoft = isMicrosoftSub(sub);
    if (microsoft && oem && !MICROSOFT_ID.test(oem)) {
      throw AppError.badRequest('VALIDATION_FAILED', 'Use letters, digits and dashes', [{ path: 'oemSubscriptionId', message: "Microsoft's subscription id has letters, digits and dashes" }]);
    }
    if (!microsoft && body.cloudTenantId) {
      throw AppError.badRequest('VALIDATION_FAILED', 'Only Microsoft licences run on a tenant', [{ path: 'cloudTenantId', message: 'Only Microsoft licences run on a tenant' }]);
    }
    return this.db.tx(async (tx) => {
      if (body.cloudTenantId) {
        const t = await tx.cloudTenant.findUnique({ where: { id: body.cloudTenantId }, select: { accountId: true } });
        if (!t || !(await this.records.isVisible('ACCOUNT', t.accountId))) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown tenant', [{ path: 'cloudTenantId', message: 'Choose a tenant you can see' }]);
      }
      if (oem) {
        const other = await tx.subscription.findFirst({ where: { oemSubscriptionId: oem, id: { not: id } }, select: { name: true } });
        if (other) throw AppError.conflict('DUPLICATE', `${microsoft ? 'Subscription id' : 'Licence key / contract id'} ${oem} is already on "${other.name}"`, { fields: ['oemSubscriptionId'] });
      }
      const { count } = await tx.subscription.updateMany({
        where: { id, version: body.version },
        data: { oemSubscriptionId: oem, ...(body.cloudTenantId !== undefined ? { cloudTenantId: body.cloudTenantId } : {}), version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this subscription. Reload and try again');
      const s = await tx.subscription.findUniqueOrThrow({
        where: { id }, include: { product: { select: PRODUCT_SELECT }, cloudTenant: { select: CLOUD_TENANT_SELECT }, changes: { orderBy: { createdAt: 'desc' } } },
      });
      return this.present(s, s.changes);
    });
  }

  onModuleInit(): void {
    this.documents.onIssue((tx, invoiceId) => this.onInvoiceIssued(tx, invoiceId));
  }

  // ───────────── Reading ─────────────

  /** Subscriptions a deal sold (or changes), with their ledger, and what the deal page may offer. */
  async forDeal(dealId: string) {
    const deal = await this.records.get('DEAL', dealId);
    return this.db.tx(async (tx) => {
      const stage = await tx.pipelineStage.findUnique({ where: { id: deal.stageId as string }, select: { kind: true } });
      const meta = await tx.deal.findUnique({ where: { id: dealId }, select: { subscriptionId: true } });
      const subs = await tx.subscription.findMany({
        where: { OR: [{ dealId }, ...(meta?.subscriptionId ? [{ id: meta.subscriptionId }] : [])] },
        include: { product: { select: PRODUCT_SELECT }, cloudTenant: { select: CLOUD_TENANT_SELECT }, changes: { orderBy: { createdAt: 'desc' } } },
        orderBy: { createdAt: 'asc' },
      });
      const won = stage?.kind === 'WON';
      const items = subs.map((s) => this.present(s, s.changes));
      return { won, kind: deal.kind ?? 'NEW', canUpsell: won && items.some((s) => s.status === 'ACTIVE' && s.seats > 0), subscriptions: items };
    });
  }

  private present(s: Subscription & { product?: { id: string; name: string; licencePublisher: string | null } | null; cloudTenant?: { id: string; primaryDomain: string; name: string | null; directoryId: string | null } | null }, changes: SubscriptionChange[]) {
    const pending = changes.filter((c) => !c.appliedAt && !c.voidedAt).reduce((n, c) => n + c.seatsDelta, 0);
    return {
      id: s.id, name: s.name, product: s.product ?? null, accountId: s.accountId, dealId: s.dealId, billingCycle: s.billingCycle,
      unitPrice: s.unitPrice.toFixed(2), discountPercent: s.discountPercent.toFixed(2), taxRate: s.taxRate.toFixed(2),
      seats: s.seats, pendingSeats: pending, startDate: ymd(s.startDate), endDate: ymd(s.endDate), status: effectiveStatus(s),
      oemSubscriptionId: s.oemSubscriptionId, cloudTenant: s.cloudTenant ?? null, microsoft: isMicrosoftSub(s), version: s.version,
      changes: changes.map((c) => ({
        id: c.id, type: c.type, seatsDelta: c.seatsDelta, seatsAfter: c.seatsAfter, effectiveDate: ymd(c.effectiveDate),
        endDateAfter: c.endDateAfter ? ymd(c.endDateAfter) : null, prorationDays: c.prorationDays, cycleDays: c.cycleDays,
        amount: c.amount.toFixed(2), dealId: c.dealId, invoiceId: c.invoiceId, appliedAt: c.appliedAt, createdAt: c.createdAt,
      })),
    };
  }

  // ───────────── Upsell, cross-sell, renewal ─────────────

  /** The parent deal (won, visible) and one of its subscriptions that can take more users on effectiveDate. */
  private async parentAndSubscription(dealId: string, subscriptionId: string, effectiveDate?: string) {
    const parent = await this.records.get('DEAL', dealId);
    return this.db.tx(async (tx) => {
      const stage = await tx.pipelineStage.findUnique({ where: { id: parent.stageId as string }, select: { kind: true } });
      if (stage?.kind !== 'WON') throw AppError.unprocessable('DEAL_NOT_WON', 'Add users or cross-sell from a closed won deal');
      const sub = await tx.subscription.findUnique({ where: { id: subscriptionId } });
      const link = await tx.deal.findUnique({ where: { id: dealId }, select: { subscriptionId: true } });
      if (!sub || (sub.dealId !== dealId && link?.subscriptionId !== sub.id)) {
        throw AppError.badRequest('VALIDATION_FAILED', 'That subscription does not belong to this deal', [{ path: 'subscriptionId', message: 'Not on this deal' }]);
      }
      const status = effectiveStatus(sub);
      if (status !== 'ACTIVE' || sub.seats < 1) {
        throw AppError.unprocessable('SUBSCRIPTION_NOT_ACTIVE', status === 'EXPIRED' ? `The subscription ended on ${ymd(sub.endDate)}` : 'The subscription is not active');
      }
      if (effectiveDate && effectiveDate > ymd(sub.endDate)) {
        throw AppError.badRequest('VALIDATION_FAILED', `The effective date is after the subscription ends (${ymd(sub.endDate)})`, [{ path: 'effectiveDate', message: 'After the end date' }]);
      }
      return { parent, sub };
    });
  }

  /** The GSTIN to quote from: given, else the one that sold the subscription, else the deal's last quote, else the caller's first. */
  private async entityFor(sub: Subscription | null, dealId: string | null, given?: string): Promise<string> {
    const id = given ?? await this.db.tx(async (tx) => {
      if (sub?.salesOrderLineId) {
        const line = await tx.salesOrderLine.findUnique({ where: { id: sub.salesOrderLineId }, select: { salesOrder: { select: { entityId: true } } } });
        if (line) return line.salesOrder.entityId;
      }
      if (dealId) {
        const q = await tx.quote.findFirst({ where: { dealId, deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { entityId: true } });
        if (q) return q.entityId;
      }
      const mine = await tx.userIssuingEntity.findFirst({ where: { userId: RequestContext.principal().userId }, select: { entityId: true } });
      return mine?.entityId ?? null;
    });
    if (!id) throw AppError.unprocessable('NO_ISSUING_ENTITY', 'Choose the GSTIN to quote from');
    await this.access.assertEntityGranted(id);
    return id;
  }

  private quoteHeader(parent: Row | null, accountId: string, entityId: string, subject: string, start: string, end: string): Row {
    return {
      subject, entityId, accountId, quoteDate: todayIst(), status: 'Draft', category: 'Software', subscriptionStart: start, subscriptionEnd: end,
      ...(parent?.contactId ? { contactId: parent.contactId } : {}),
      ...(parent?.ownerId ? { ownerId: parent.ownerId } : {}),
    };
  }

  private snap<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof ProrateError) throw AppError.badRequest('VALIDATION_FAILED', e.message, [{ path: 'effectiveDate', message: e.message }]);
      throw e;
    }
  }

  private async upsellPlan(dealId: string, body: z.infer<typeof UpsellPreviewBody>): Promise<Plan & { snapshot: LineSnapshot }> {
    const { parent, sub } = await this.parentAndSubscription(dealId, body.subscriptionId, body.effectiveDate);
    const { listPrice, priceSource } = await this.db.tx((tx) => addOnListPrice(tx, sub));
    const snapshot = this.snap(() => addSeatsSnapshot(sub, body.effectiveDate, listPrice, priceSource));
    const entityId = await this.entityFor(sub, dealId, body.entityId);
    const users = `${body.seats} user${body.seats === 1 ? '' : 's'}`;
    const quote = {
      ...this.quoteHeader(parent, sub.accountId, entityId, `Add-on ${users} · ${sub.name}`, body.effectiveDate, ymd(sub.endDate)),
      lines: [{
        productId: sub.productId, description: lineDescription(sub.name, body.seats, snapshot), hsnSac: sub.hsnSac, isService: true,
        quantity: String(body.seats), unitPrice: snapshot.unitPrice, discountPercent: sub.discountPercent.toFixed(2), taxRate: sub.taxRate.toFixed(2),
        billingTerm: termOf(sub.billingCycle), serviceStart: body.effectiveDate, subscriptionId: sub.id, subscriptionAction: 'ADD_SEATS', snapshot,
      }],
    };
    return { kind: 'UPSELL', parent, sub, snapshot, dealName: `Add ${users} · ${sub.name}`, quote };
  }

  private async crossSellPlan(dealId: string, body: z.infer<typeof CrossSellPreviewBody>): Promise<Plan & { snapshot: LineSnapshot | null }> {
    const parent = await this.records.get('DEAL', dealId);
    const { sub } = body.alignToSubscriptionId
      ? await this.parentAndSubscription(dealId, body.alignToSubscriptionId, body.effectiveDate)
      : await this.db.tx(async (tx) => {
        const stage = await tx.pipelineStage.findUnique({ where: { id: parent.stageId as string }, select: { kind: true } });
        if (stage?.kind !== 'WON') throw AppError.unprocessable('DEAL_NOT_WON', 'Add users or cross-sell from a closed won deal');
        return { sub: null };
      });
    if (!parent.accountId) throw AppError.unprocessable('NO_ACCOUNT', 'The parent deal has no account');
    if (!(await this.records.isVisible('PRODUCT', body.productId))) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown product', [{ path: 'productId', message: 'Unknown product' }]);
    const product = await this.db.tx((tx) => tx.product.findUnique({ where: { id: body.productId } }));
    if (!product || product.billingType !== 'Recurring') {
      throw AppError.badRequest('VALIDATION_FAILED', 'Cross-sell a subscription product (Software or AMC)', [{ path: 'productId', message: 'Not a subscription product' }]);
    }
    if (sub && product.id === sub.productId) {
      throw AppError.badRequest('VALIDATION_FAILED', 'That is the same product: add users instead', [{ path: 'productId', message: 'Same product as the subscription' }]);
    }
    const term: BillingTerm = body.billingTerm ?? ((BILLING_TERMS as readonly string[]).includes(product.billingFrequency ?? '') ? product.billingFrequency as BillingTerm : 'Annual');
    const listPrice = termPrice(product[PRICE_FIELDS[term]], term);
    if (!listPrice) throw AppError.badRequest('VALIDATION_FAILED', `The product has no ${term.toLowerCase()} price in its price book`, [{ path: 'billingTerm', message: 'No price for this term' }]);
    const snapshot = sub ? this.snap(() => coTermSnapshot(listPrice, cycleOf(term), sub, body.effectiveDate)) : null;
    const entityId = await this.entityFor(sub, dealId, body.entityId);
    const months = product.termMonths ?? 12;
    const end = snapshot?.endDate ?? addMonthsEnd(body.effectiveDate, wholeTermMonths(months, term));
    const quote = {
      ...this.quoteHeader(parent, parent.accountId as string, entityId, `${product.name} · ${String(parent.name)}`, body.effectiveDate, end),
      lines: [{
        productId: product.id, description: snapshot ? lineDescription(product.name, body.seats, snapshot) : product.name, hsnSac: product.hsnSac,
        isService: true, quantity: String(body.seats), unitPrice: snapshot?.unitPrice ?? listPrice, taxRate: product.taxRate.toFixed(2),
        billingTerm: term, serviceStart: body.effectiveDate, ...(snapshot ? { snapshot } : {}),
      }],
    };
    return { kind: 'CROSS_SELL', parent, sub, snapshot, dealName: `${product.name} · ${String(parent.name)}`, quote };
  }

  private async renewalPlan(subscriptionId: string, entityId?: string): Promise<Plan> {
    const sub = await this.db.tx((tx) => tx.subscription.findUnique({ where: { id: subscriptionId } }));
    if (!sub || !(await this.records.isVisible('ACCOUNT', sub.accountId))) throw AppError.notFound('Subscription not found');
    if (sub.status !== 'ACTIVE' || sub.seats < 1) throw AppError.unprocessable('SUBSCRIPTION_NOT_ACTIVE', 'The subscription is not active');
    const parent = sub.dealId && (await this.records.isVisible('DEAL', sub.dealId)) ? await this.records.get('DEAL', sub.dealId) : null;
    const snapshot: LineSnapshot = { ...renewalSnapshot(sub, await this.db.tx((tx) => latestListPrice(tx, sub))), priceSource: 'PRICE_BOOK' };
    const entity = await this.entityFor(sub, sub.dealId, entityId);
    const quote = {
      ...this.quoteHeader(parent, sub.accountId, entity, `Renewal · ${sub.name}`, snapshot.periodStart, snapshot.endDate),
      lines: [{
        productId: sub.productId, description: lineDescription(sub.name, sub.seats, snapshot), hsnSac: sub.hsnSac, isService: true,
        quantity: String(sub.seats), unitPrice: snapshot.unitPrice, discountPercent: sub.discountPercent.toFixed(2), taxRate: sub.taxRate.toFixed(2),
        billingTerm: termOf(sub.billingCycle), subscriptionId: sub.id, subscriptionAction: 'RENEWAL', snapshot,
      }],
    };
    return { kind: 'RENEWAL', parent, sub, dealName: `Renewal · ${sub.name}`, quote };
  }

  /** What the quote would come to, priced by the document engine itself (nothing is saved). */
  private async previewOf(plan: Plan & { snapshot: LineSnapshot | null }) {
    const { data, lines } = await this.documents.dryRun('QUOTE', plan.quote);
    const line = lines[0]!;
    const s = plan.snapshot;
    const seats = Number(line.quantity);
    return {
      seats, billingCycle: s?.billingCycle ?? cycleOf(line.billingTerm), listPrice: s?.listPrice ?? line.unitPrice,
      perUserPrice: line.unitPrice, effectiveDate: line.serviceStart, periodStart: s?.periodStart ?? line.serviceStart, periodEnd: s?.periodEnd ?? line.serviceEnd,
      endDate: line.termEnd, remainingDays: s?.remainingDays ?? null, cycleDays: s?.cycleDays ?? null, priceSource: s?.priceSource ?? 'PRICE_BOOK',
      description: line.description, discountPercent: line.discountPercent ?? '0',
      subtotal: money(data.subTotal), discount: money(data.discountTotal), taxable: money(data.taxableTotal),
      cgst: money(data.cgstTotal), sgst: money(data.sgstTotal), igst: money(data.igstTotal), taxMode: data.taxMode,
      gst: new Prisma.Decimal(money(data.cgstTotal)).plus(money(data.sgstTotal)).plus(money(data.igstTotal)).toFixed(2), total: money(data.grandTotal),
      subscription: plan.sub ? { id: plan.sub.id, name: plan.sub.name, seats: plan.sub.seats, endDate: ymd(plan.sub.endDate), newSeats: plan.kind === 'UPSELL' ? plan.sub.seats + seats : null } : null,
    };
  }

  async upsellPreview(dealId: string, body: z.infer<typeof UpsellPreviewBody>) {
    return this.previewOf(await this.upsellPlan(dealId, body));
  }

  async crossSellPreview(dealId: string, body: z.infer<typeof CrossSellPreviewBody>) {
    return this.previewOf(await this.crossSellPlan(dealId, body));
  }

  async upsell(dealId: string, body: UpsellBody) {
    return this.createDeal(body.requestKey, () => this.upsellPlan(dealId, body));
  }

  async crossSell(dealId: string, body: CrossSellBody) {
    return this.createDeal(body.requestKey, () => this.crossSellPlan(dealId, body));
  }

  async renew(subscriptionId: string, body: z.infer<typeof RenewBody>) {
    return this.createDeal(body.requestKey, () => this.renewalPlan(subscriptionId, body.entityId));
  }

  /**
   * The new deal and its quote v1 (with PDF) in one transaction. A repeated requestKey returns what the first
   * request created, so a double submit makes one deal.
   */
  private async createDeal(requestKey: string | undefined, plan: () => Promise<Plan>) {
    if (requestKey) {
      const done = await this.replay(requestKey);
      if (done) return done;
    }
    await this.access.assertCan('DEAL', 'create');
    await this.access.assertCan('QUOTE', 'create');
    const p = await plan();
    try {
      return await this.db.tx(async (tx) => {
        const parent = p.parent;
        // The new deal and its quote belong to the original deal's owner, whoever clicks the button.
        const ownerFrom = (parent?.ownerId as string | undefined)
          ?? (p.sub?.dealId ? (await tx.deal.findUnique({ where: { id: p.sub.dealId }, select: { ownerId: true } }))?.ownerId : null) ?? null;
        const deal = await this.records.create('DEAL', {
          name: p.dealName, kind: p.kind, dealType: p.kind === 'RENEWAL' ? 'Renewal' : p.kind === 'UPSELL' ? 'Upsell' : 'Existing Business',
          accountId: p.quote.accountId, closingDate: p.quote.subscriptionStart,
          ...(parent ? { parentDealId: parent.id } : {}),
          ...(parent?.contactId ? { contactId: parent.contactId } : {}),
        }, { ownerFrom });
        await tx.deal.update({
          where: { id: deal.id as string },
          data: { requestKey: requestKey ?? null, subscriptionId: p.kind === 'CROSS_SELL' ? null : p.sub?.id ?? null },
        });
        const quote = await this.records.create('QUOTE', { ...p.quote, dealId: deal.id }, { ownerFrom });
        await tx.deal.update({ where: { id: deal.id as string }, data: { amount: new Prisma.Decimal(String(quote.taxableTotal)) } });
        const version = await this.versions.create(quote.id as string);
        if (parent) {
          await recordEvent(tx, 'DEAL', parent.id as string, `${p.kind}_CREATED`, {
            dealId: deal.id, quoteId: quote.id, subscriptionId: p.sub?.id ?? null, seats: Number((p.quote.lines as Row[])[0]!.quantity),
          });
        }
        return { deal: await this.records.get('DEAL', deal.id as string), quote: await this.records.get('QUOTE', quote.id as string), version, replayed: false };
      });
    } catch (e) {
      if (requestKey && isUnique(e)) {
        const done = await this.replay(requestKey);
        if (done) return done;
      }
      throw e;
    }
  }

  private async replay(requestKey: string) {
    const found = await this.db.tx((tx) => tx.deal.findFirst({
      where: { requestKey }, select: { id: true, quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 1, select: { id: true } } },
    }));
    if (!found) return null;
    const quoteId = found.quotes[0]?.id;
    return {
      deal: await this.records.get('DEAL', found.id),
      quote: quoteId ? await this.records.get('QUOTE', quoteId) : null,
      version: null,
      replayed: true,
    };
  }

  // ───────────── Applying licences from invoices ─────────────

  /** Runs inside the issue transaction: record a ledger row per licence line, and apply it now unless payment is awaited. */
  private async onInvoiceIssued(tx: Tx, invoiceId: string): Promise<void> {
    const settings = await tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { seatApplyOn: true } });
    const applyNow = (settings?.seatApplyOn ?? 'INVOICE_ISSUED') === 'INVOICE_ISSUED';
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      include: { lines: { orderBy: { sortOrder: 'asc' } }, salesOrder: { select: { dealId: true } }, quote: { select: { dealId: true } } },
    });
    const dealId = invoice.salesOrder?.dealId ?? invoice.quote?.dealId ?? null;
    const recorded: string[] = [];
    for (const line of invoice.lines) {
      const change = await this.recordChange(tx, invoice, line, dealId);
      if (!change) continue;
      recorded.push(change.id);
      if (applyNow) await this.apply(tx, change.id);
    }
    if (recorded.length) await recordEvent(tx, 'INVOICE', invoiceId, applyNow ? 'SEATS_APPLIED' : 'SEATS_PENDING', { changes: recorded });
  }

  /** The ledger row for one invoice line, or null when the line does not change licences. Idempotent per line. */
  private async recordChange(
    tx: Tx, invoice: { id: string; accountId: string; invoiceDate: Date; cloudTenantId?: string | null }, line: InvoiceLine, dealId: string | null,
  ): Promise<SubscriptionChange | null> {
    const existing = await tx.subscriptionChange.findUnique({ where: { invoiceLineId: line.id } });
    if (existing) return existing;
    const snap = (line.snapshot as LineSnapshot | null) ?? null;
    const prorata = (line.prorata as { days?: number; periodDays?: number } | null) ?? null;
    const seats = Math.floor(Number(line.quantity));
    if (seats < 1) return null;
    // An order line already counted (licences sold before subscriptions existed, or invoiced before) adds nothing again.
    if (line.orderLineId && (await this.orderLineCounted(tx, line.orderLineId))) return null;

    const base = {
      tenantId: RequestContext.principal().tenantId, effectiveDate: line.serviceStart ?? invoice.invoiceDate, amount: line.taxable,
      prorationDays: snap?.remainingDays ?? prorata?.days ?? null, cycleDays: snap?.cycleDays ?? prorata?.periodDays ?? null,
      dealId, invoiceId: invoice.id, invoiceLineId: line.id, orderLineId: line.orderLineId, createdBy: RequestContext.principal().userId,
    };

    if (line.subscriptionId && line.subscriptionAction === 'ADD_SEATS') {
      return tx.subscriptionChange.create({ data: { ...base, subscriptionId: line.subscriptionId, type: 'ADD_SEATS', seatsDelta: seats } });
    }
    if (line.subscriptionId && line.subscriptionAction === 'RENEWAL') {
      const sub = await tx.subscription.findUniqueOrThrow({ where: { id: line.subscriptionId } });
      return tx.subscriptionChange.create({
        data: { ...base, subscriptionId: sub.id, type: 'RENEWAL', seatsDelta: seats - sub.seats, seatsAfter: seats, endDateAfter: line.termEnd },
      });
    }
    if (line.parentLineId) {
      // Added on a sales order ("Add licences"): the subscription that order line started.
      const sub = await tx.subscription.findUnique({ where: { salesOrderLineId: line.parentLineId } });
      if (!sub) return null;
      return tx.subscriptionChange.create({ data: { ...base, subscriptionId: sub.id, type: 'ADD_SEATS', seatsDelta: seats } });
    }
    if (line.billingTerm && line.serviceStart && line.termEnd) {
      // A new licence: a new subscription, which the change then fills.
      const earlier = line.orderLineId ? await tx.subscription.findUnique({ where: { salesOrderLineId: line.orderLineId } }) : null;
      if (earlier && earlier.status !== 'CANCELLED') return null;
      const product = line.productId ? await tx.product.findUnique({ where: { id: line.productId }, select: { name: true } }) : null;
      // Invoiced again after its first invoice was cancelled: the same subscription starts over.
      const sub = earlier ? await tx.subscription.update({
        where: { id: earlier.id },
        data: {
          status: 'ACTIVE', seats: 0, startDate: line.serviceStart, endDate: line.termEnd, dealId: dealId ?? earlier.dealId, version: { increment: 1 },
          cloudTenantId: invoice.cloudTenantId ?? earlier.cloudTenantId,
          unitPrice: new Prisma.Decimal(snap?.listPrice ?? line.unitPrice.toFixed(2)), discountPercent: line.discountPercent, taxRate: line.taxRate,
        },
      }) : await tx.subscription.create({
        data: {
          tenantId: base.tenantId, accountId: invoice.accountId, productId: line.productId, dealId, salesOrderLineId: line.orderLineId, cloudTenantId: invoice.cloudTenantId,
          name: product?.name ?? line.description.slice(0, 200), billingCycle: cycleOf(line.billingTerm),
          unitPrice: new Prisma.Decimal(snap?.listPrice ?? line.unitPrice.toFixed(2)), discountPercent: line.discountPercent, taxRate: line.taxRate,
          hsnSac: line.hsnSac, seats: 0, startDate: line.serviceStart, endDate: line.termEnd,
        },
      });
      return tx.subscriptionChange.create({ data: { ...base, subscriptionId: sub.id, type: 'NEW', seatsDelta: seats } });
    }
    return null;
  }

  /** Apply one ledger row: lock the subscription row, skip if already applied, then move seats and dates. */
  private async apply(tx: Tx, changeId: string): Promise<void> {
    const change = await tx.subscriptionChange.findUniqueOrThrow({ where: { id: changeId } });
    await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${change.subscriptionId}::uuid FOR UPDATE`;
    const fresh = await tx.subscriptionChange.findUniqueOrThrow({ where: { id: changeId } });
    if (fresh.appliedAt) return;
    const sub = await tx.subscription.findUniqueOrThrow({ where: { id: change.subscriptionId } });
    const seats = change.type === 'RENEWAL' ? (change.seatsAfter ?? sub.seats + change.seatsDelta) : sub.seats + change.seatsDelta;
    // A renewal moves every user to the price it was invoiced at, for the new term.
    const renewedAt = change.type === 'RENEWAL' && change.invoiceLineId
      ? await tx.invoiceLine.findUnique({ where: { id: change.invoiceLineId }, select: { unitPrice: true, discountPercent: true } })
      : null;
    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        seats: Math.max(0, seats), version: { increment: 1 },
        ...(change.type === 'RENEWAL' && change.endDateAfter ? { endDate: change.endDateAfter, status: 'ACTIVE' } : {}),
        ...(renewedAt ? { unitPrice: renewedAt.unitPrice, discountPercent: renewedAt.discountPercent } : {}),
      },
    });
    await tx.subscriptionChange.update({ where: { id: changeId }, data: { appliedAt: new Date(), seatsAfter: Math.max(0, seats) } });
  }

  /** An order line counts once: a change from it still stands (not voided, its invoice not cancelled). Rows from before invoices (backfill) count. */
  private async orderLineCounted(tx: Tx, orderLineId: string): Promise<boolean> {
    const changes = await tx.subscriptionChange.findMany({
      where: { orderLineId, voidedAt: null, type: { not: 'REVERSAL' } }, select: { id: true, invoiceId: true },
    });
    if (changes.some((c) => !c.invoiceId)) return true;
    const ids = changes.map((c) => c.invoiceId!);
    if (!ids.length) return false;
    return (await tx.invoice.count({ where: { id: { in: ids }, invoiceType: 'Tax invoice', status: { not: 'Cancelled' } } })) > 0;
  }

  /**
   * Cancel an invoice (draft, issued or paid). Its amounts stay as issued; licences it added are taken back with a
   * REVERSAL row each, and changes still waiting for issue or payment are voided. A renewal that has taken effect
   * cannot be cancelled here: its end date and price have moved on.
   */
  async cancelInvoice(invoiceId: string, reason: string | null) {
    await this.access.assertCan('INVOICE', 'edit');
    return this.db.tx(async (tx) => {
      const row = await this.records.findVisible(this.records.def('INVOICE'), invoiceId, 'edit');
      if (row.status === 'Cancelled') throw AppError.conflict('ALREADY_CANCELLED', 'This invoice is already cancelled');
      const changes = await tx.subscriptionChange.findMany({ where: { invoiceId, type: { not: 'REVERSAL' }, voidedAt: null } });
      if (changes.some((c) => c.type === 'RENEWAL' && c.appliedAt)) {
        throw AppError.conflict('RENEWAL_APPLIED', 'This invoice renewed a subscription. Renewals that have taken effect cannot be cancelled here');
      }
      const note = reason?.trim() ? `Cancelled: ${reason.trim()}` : null;
      const { count } = await tx.invoice.updateMany({
        where: { id: invoiceId, version: row.version as number, status: row.status as string },
        data: {
          status: 'Cancelled', version: { increment: 1 },
          ...(note ? { notes: row.notes ? `${String(row.notes)}\n${note}` : note } : {}),
        },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this invoice. Reload and try again');
      const reversed: string[] = [];
      const voided: string[] = [];
      for (const c of changes) {
        if (!c.appliedAt) {
          await tx.subscriptionChange.update({ where: { id: c.id }, data: { voidedAt: new Date() } });
          voided.push(c.id);
          continue;
        }
        await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${c.subscriptionId}::uuid FOR UPDATE`;
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id: c.subscriptionId } });
        const seats = Math.max(0, sub.seats - c.seatsDelta);
        await tx.subscription.update({
          where: { id: sub.id },
          data: { seats, version: { increment: 1 }, ...(c.type === 'NEW' && seats === 0 ? { status: 'CANCELLED' } : {}) },
        });
        const r = await tx.subscriptionChange.create({
          data: {
            tenantId: c.tenantId, subscriptionId: c.subscriptionId, type: 'REVERSAL', seatsDelta: -c.seatsDelta, seatsAfter: seats,
            effectiveDate: c.effectiveDate, amount: c.amount.negated(), dealId: c.dealId, invoiceId, orderLineId: c.orderLineId,
            appliedAt: new Date(), createdBy: RequestContext.principal().userId,
          },
        });
        reversed.push(r.id);
      }
      const stockReturned = row.status === 'Draft' ? 0 : await this.inventory.returnInvoiceStock(tx, invoiceId);
      await recordEvent(tx, 'INVOICE', invoiceId, 'INVOICE_CANCELLED', { from: row.status, reason: reason?.trim() || null, reversed, voided, stockReturned });
      return this.records.get('INVOICE', invoiceId);
    });
  }

  /** A paid invoice back to issued (payment bounced or recorded by mistake). Licences already applied stay. */
  async markUnpaid(invoiceId: string) {
    await this.access.assertCan('INVOICE', 'edit');
    return this.db.tx(async (tx) => {
      const row = await this.records.findVisible(this.records.def('INVOICE'), invoiceId, 'edit');
      if (row.status !== 'Paid') throw AppError.conflict('NOT_PAID', 'Only a paid invoice can be marked unpaid');
      const { count } = await tx.invoice.updateMany({
        where: { id: invoiceId, version: row.version as number, status: 'Paid' },
        data: { status: 'Issued', amountPaid: new Prisma.Decimal(0), version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this invoice. Reload and try again');
      await recordEvent(tx, 'INVOICE', invoiceId, 'PAYMENT_REVERSED', {});
      return this.records.get('INVOICE', invoiceId);
    });
  }

  /** Mark an issued invoice paid, and apply any licences that were waiting for the payment. */
  async confirmPayment(invoiceId: string) {
    await this.access.assertCan('INVOICE', 'edit');
    return this.db.tx(async (tx) => {
      const row = await this.records.findVisible(this.records.def('INVOICE'), invoiceId, 'edit');
      if (row.status !== 'Issued') throw AppError.conflict('NOT_ISSUED', row.status === 'Paid' ? 'This invoice is already paid' : 'Issue the invoice first');
      const { count } = await tx.invoice.updateMany({
        where: { id: invoiceId, version: row.version as number, status: 'Issued' },
        data: { status: 'Paid', amountPaid: row.grandTotal as Prisma.Decimal, version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this invoice. Reload and try again');
      const pending = await tx.subscriptionChange.findMany({ where: { invoiceId, appliedAt: null, voidedAt: null }, select: { id: true } });
      for (const c of pending) await this.apply(tx, c.id);
      await recordEvent(tx, 'INVOICE', invoiceId, 'PAYMENT_CONFIRMED', { appliedChanges: pending.map((c) => c.id) });
      return this.records.get('INVOICE', invoiceId);
    });
  }

  // ───────────── Settings ─────────────

  async settings() {
    const s = await this.db.tx((tx) => tx.orgSettings.findUnique({ where: { tenantId: RequestContext.principal().tenantId }, select: { seatApplyOn: true } }));
    return { seatApplyOn: s?.seatApplyOn ?? 'INVOICE_ISSUED' };
  }

  async updateSettings(body: z.infer<typeof SettingsBody>) {
    const tenantId = RequestContext.principal().tenantId;
    await this.db.tx((tx) => tx.orgSettings.upsert({ where: { tenantId }, create: { tenantId, seatApplyOn: body.seatApplyOn }, update: { seatApplyOn: body.seatApplyOn } }));
    return this.settings();
  }
}

/** Last day of a term of `months` months from start (1 Apr + 12 → 31 Mar). */
function addMonthsEnd(start: string, months: number): string {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = index % 12;
  const dim = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const next = new Date(Date.UTC(ny, nm, Math.min(d, dim)));
  return new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10);
}

@Controller()
export class SubscriptionsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Get('deals/:id/subscriptions')
  @RequirePermission('DEAL', 'view')
  forDeal(@Param('id', ParseUUIDPipe) id: string) { return this.subs.forDeal(id); }

  @Post('deals/:id/upsell/preview')
  @HttpCode(200)
  @RequirePermission('DEAL', 'view')
  upsellPreview(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpsellPreviewBody)) body: z.infer<typeof UpsellPreviewBody>) {
    return this.subs.upsellPreview(id, body);
  }

  @Post('deals/:id/upsell')
  @HttpCode(201)
  @RequirePermission('DEAL', 'create')
  upsell(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpsellBody)) body: UpsellBody) { return this.subs.upsell(id, body); }

  @Post('deals/:id/cross-sell/preview')
  @HttpCode(200)
  @RequirePermission('DEAL', 'view')
  crossSellPreview(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CrossSellPreviewBody)) body: z.infer<typeof CrossSellPreviewBody>) {
    return this.subs.crossSellPreview(id, body);
  }

  @Post('deals/:id/cross-sell')
  @HttpCode(201)
  @RequirePermission('DEAL', 'create')
  crossSell(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CrossSellBody)) body: CrossSellBody) { return this.subs.crossSell(id, body); }

  @Patch('subscriptions/:id/oem')
  setOem(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(OemBody)) body: z.infer<typeof OemBody>) {
    return this.subs.setOem(id, body);
  }

  @Post('subscriptions/:id/renewal')
  @HttpCode(201)
  @RequirePermission('DEAL', 'create')
  renew(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RenewBody)) body: z.infer<typeof RenewBody>) { return this.subs.renew(id, body); }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'edit')
  cancelInvoice(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>) { return this.subs.cancelInvoice(id, body.reason ?? null); }

  @Post('invoices/:id/mark-unpaid')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'edit')
  markUnpaid(@Param('id', ParseUUIDPipe) id: string) { return this.subs.markUnpaid(id); }

  @Post('invoices/:id/confirm-payment')
  @HttpCode(200)
  @RequirePermission('INVOICE', 'edit')
  confirmPayment(@Param('id', ParseUUIDPipe) id: string) { return this.subs.confirmPayment(id); }

  @Get('admin/subscription-settings')
  @RequireSystemPermission('settings.manage')
  settings() { return this.subs.settings(); }

  @Patch('admin/subscription-settings')
  @RequireSystemPermission('settings.manage')
  updateSettings(@Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>) { return this.subs.updateSettings(body); }
}
