import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RequestContext } from '../../core/context/request-context';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';

/** contoso.onmicrosoft.com from "https://www.Contoso.onmicrosoft.com/" */
export function normaliseDomain(v: string): string {
  return v.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
}
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const zDomain = z.string().max(253).transform(normaliseDomain).refine((v) => DOMAIN.test(v), 'Use a domain such as contoso.onmicrosoft.com');

export const TenantInput = z.object({
  provider: z.enum(['Microsoft', 'Google', 'Other']).default('Microsoft'),
  name: z.string().trim().max(200).nullable().optional(),
  /** Microsoft's tenant id (directory id), a GUID; Entra admin centre → Overview. */
  directoryId: z.string().trim().toLowerCase()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'A tenant id looks like 72f988bf-86f1-41af-91ab-2d7cd011db47').nullable().optional(),
  primaryDomain: zDomain,
  customDomains: z.array(zDomain).max(50).default([]),
  notes: z.string().trim().max(2000).nullable().optional(),
  isActive: z.boolean().default(true),
}).strict();
export type TenantInput = z.infer<typeof TenantInput>;
const TenantPatch = TenantInput.partial().strict();

const fieldError = (path: string, message: string) => AppError.badRequest('VALIDATION_FAILED', message, [{ path, message }]);

/**
 * A licence publisher belongs to Software, and a Microsoft tenant to Microsoft licences: a deal or document that
 * stops being one loses the other. A tenant given without a publisher means Microsoft (as it did before publishers).
 */
export function alignLicenceFields(data: Record<string, unknown>, merged: (k: string) => unknown, isCreate: boolean): void {
  const touched = (k: string) => k in data;
  if (touched('cloudTenantId') && data.cloudTenantId && !merged('licencePublisher')) {
    data.licencePublisher = 'Microsoft';
    if (!merged('category')) data.category = 'Software';
  }
  if ((isCreate || touched('category') || touched('licencePublisher')) && merged('licencePublisher') && merged('category') !== 'Software') {
    data.licencePublisher = null;
  }
  if ((isCreate || ['category', 'licencePublisher', 'cloudTenantId'].some(touched)) && merged('cloudTenantId') && merged('licencePublisher') !== 'Microsoft') {
    data.cloudTenantId = null;
  }
}

/**
 * A deal or document's end customer and cloud tenant agree with its account: the end customer is another company,
 * and the tenant is one of the end customer's (else the account's).
 */
export async function checkEndCustomer(tx: Tx, merged: (k: string) => unknown, changed: (k: string) => boolean): Promise<void> {
  if (!['accountId', 'endCustomerId', 'cloudTenantId'].some(changed)) return;
  const accountId = merged('accountId') as string | null | undefined;
  const endCustomerId = merged('endCustomerId') as string | null | undefined;
  const cloudTenantId = merged('cloudTenantId') as string | null | undefined;
  if (endCustomerId && endCustomerId === accountId) throw fieldError('endCustomerId', 'The end customer is the account itself: leave it empty');
  if (!cloudTenantId) return;
  const owner = endCustomerId ?? accountId;
  const t = await tx.cloudTenant.findUnique({ where: { id: cloudTenantId }, select: { accountId: true } });
  if (!t || t.accountId !== owner) {
    throw fieldError('cloudTenantId', endCustomerId ? "Pick one of the end customer's tenants" : "Pick one of the account's tenants, or set the end customer first");
  }
}

type TenantRow = Awaited<ReturnType<Tx['cloudTenant']['findUniqueOrThrow']>>;
const present = (t: TenantRow & { _count?: { subscriptions: number; invoices: number; deals: number } }) => ({
  id: t.id, accountId: t.accountId, provider: t.provider, name: t.name, directoryId: t.directoryId, primaryDomain: t.primaryDomain,
  customDomains: t.customDomains, notes: t.notes, isActive: t.isActive, createdAt: t.createdAt, updatedAt: t.updatedAt,
  ...(t._count ? { used: t._count } : {}),
});

/** A customer's Microsoft tenants, kept on its account; access follows the account. */
@Injectable()
export class CloudTenantsService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly records: RecordsService) {}

  private async assertAccount(accountId: string, mode: 'view' | 'edit') {
    await this.access.assertCan('ACCOUNT', mode);
    await this.records.findVisible(this.records.def('ACCOUNT'), accountId, mode);
  }

  /** Tenants of the given accounts (an end customer and its billing account), for pickers and the account page. */
  async list(accountIds: string[]) {
    await this.access.assertCan('ACCOUNT', 'view');
    const visible: string[] = [];
    for (const id of [...new Set(accountIds)].slice(0, 10)) if (await this.records.isVisible('ACCOUNT', id)) visible.push(id);
    if (!visible.length) return [];
    const rows = await this.db.tx((tx) => tx.cloudTenant.findMany({
      where: { accountId: { in: visible } },
      include: { _count: { select: { subscriptions: true, invoices: true, deals: true } } },
      orderBy: [{ isActive: 'desc' }, { primaryDomain: 'asc' }],
    }));
    return rows.map(present);
  }

  private async assertUnique(tx: Tx, input: { directoryId?: string | null; primaryDomain?: string }, exceptId?: string) {
    const clash = async (where: object, field: string, what: string) => {
      const other = await tx.cloudTenant.findFirst({ where: { ...where, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { accountId: true } });
      if (!other) return;
      const acc = (await this.records.isVisible('ACCOUNT', other.accountId)) ? await tx.account.findUnique({ where: { id: other.accountId }, select: { name: true } }) : null;
      throw AppError.conflict('DUPLICATE', `This ${what} is already recorded${acc ? ` on ${acc.name}` : ' on another account'}`, { fields: [field] });
    };
    if (input.directoryId) await clash({ directoryId: input.directoryId }, 'directoryId', 'tenant id');
    if (input.primaryDomain) await clash({ primaryDomain: input.primaryDomain }, 'primaryDomain', 'domain');
  }

  async create(accountId: string, input: TenantInput) {
    await this.assertAccount(accountId, 'edit');
    return this.db.tx(async (tx) => {
      await this.assertUnique(tx, input);
      const t = await tx.cloudTenant.create({
        data: { ...input, customDomains: [...new Set(input.customDomains.filter((d) => d !== input.primaryDomain))], tenantId: RequestContext.principal().tenantId, accountId },
      });
      return present(t);
    });
  }

  async update(id: string, input: z.infer<typeof TenantPatch>) {
    const current = await this.db.tx((tx) => tx.cloudTenant.findUnique({ where: { id } }));
    if (!current) throw AppError.notFound('Tenant not found');
    await this.assertAccount(current.accountId, 'edit');
    return this.db.tx(async (tx) => {
      await this.assertUnique(tx, input, id);
      const primary = input.primaryDomain ?? current.primaryDomain;
      const t = await tx.cloudTenant.update({
        where: { id },
        data: { ...input, ...(input.customDomains ? { customDomains: [...new Set(input.customDomains.filter((d) => d !== primary))] } : {}) },
      });
      return present(t);
    });
  }

  /** Only a tenant nothing points at; one in use is deactivated instead. */
  async remove(id: string) {
    const current = await this.db.tx((tx) => tx.cloudTenant.findUnique({ where: { id }, include: { _count: { select: { subscriptions: true, invoices: true, salesOrders: true, quotes: true, deals: true } } } }));
    if (!current) throw AppError.notFound('Tenant not found');
    await this.assertAccount(current.accountId, 'edit');
    if (Object.values(current._count).some((n) => n > 0)) {
      throw AppError.conflict('TENANT_IN_USE', 'Deals, documents or subscriptions use this tenant: deactivate it instead');
    }
    await this.db.tx((tx) => tx.cloudTenant.delete({ where: { id } }));
  }
}

@Controller()
export class CloudTenantsController {
  constructor(private readonly svc: CloudTenantsService) {}

  /** ?accountId=a&accountId=b */
  @Get('cloud-tenants')
  list(@Query('accountId') accountId?: string | string[]) {
    const ids = (Array.isArray(accountId) ? accountId : accountId ? [accountId] : []).filter((x) => z.string().uuid().safeParse(x).success);
    return this.svc.list(ids);
  }

  @Post('accounts/:id/cloud-tenants')
  create(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TenantInput)) body: TenantInput) {
    return this.svc.create(id, body);
  }

  @Patch('cloud-tenants/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TenantPatch)) body: z.infer<typeof TenantPatch>) {
    return this.svc.update(id, body);
  }

  @Delete('cloud-tenants/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.svc.remove(id);
  }
}
