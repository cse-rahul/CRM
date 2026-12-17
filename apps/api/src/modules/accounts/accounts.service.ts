import { Injectable } from '@nestjs/common';
import { Prisma, type Account } from '@prisma/client';
import { AccessService, type ScopeFields } from '../../core/access/access.service';
import { RequestContext } from '../../core/context/request-context';
import { buildFilter, type FieldKind } from '../../core/crud/filter';
import { orderBy, selectFields, toPage, type ListQuery, type Page } from '../../core/crud/list-query';
import { CustomFieldsService, type StoredValues } from '../../core/custom-fields/custom-fields.service';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { AuditService, type TimelineFilter } from '../../core/audit/audit.service';
import type { CreateAccount, UpdateAccount } from './accounts.dto';

const MODULE = 'ACCOUNT' as const;
const SCOPE: ScopeFields = { ownerField: 'ownerId', ownerRelation: 'owner', territoryField: 'territoryId' };
const FIELDS = [
  'name', 'gstin', 'pan', 'industry', 'website', 'phone', 'billingStateCode', 'billingAddress', 'shippingAddress',
  'creditLimit', 'ownerId', 'territoryId', 'customFields', 'createdAt', 'updatedAt',
] as const;
const SORTABLE = ['name', 'createdAt', 'updatedAt'] as const;
/** Every response carries the owner's name, so lists can show it without a second request. */
const OWNER = { owner: { select: { id: true, name: true } } } as const;
const FILTERABLE: Record<string, FieldKind> = {
  name: 'string', gstin: 'string', pan: 'string', industry: 'string', phone: 'string', website: 'string',
  billingStateCode: 'string', creditLimit: 'number', ownerId: 'uuid', territoryId: 'uuid', createdAt: 'date', updatedAt: 'date',
};

/** DTO → Prisma data: decimal strings to Decimal, JSON nulls to DbNull. */
function toData(input: UpdateAccount) {
  const { creditLimit, billingAddress, shippingAddress, customFields, ...rest } = input;
  const json = (v: unknown) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue | undefined));
  return {
    ...rest,
    ...(creditLimit !== undefined ? { creditLimit: creditLimit === null ? null : new Prisma.Decimal(creditLimit) } : {}),
    ...(billingAddress !== undefined ? { billingAddress: json(billingAddress) } : {}),
    ...(shippingAddress !== undefined ? { shippingAddress: json(shippingAddress) } : {}),
    ...(customFields !== undefined ? { customFields: customFields as Prisma.InputJsonValue } : {}),
  };
}

/** JSON shape: decimals as strings, never numbers. */
function serialize<T extends Partial<Account>>(a: T) {
  return { ...a, creditLimit: a.creditLimit == null ? a.creditLimit : a.creditLimit.toFixed(2) };
}

/**
 * The reference module: every business module follows this shape. Scope and field rules come from
 * AccessService; audit rows are written by the database trigger.
 */
@Injectable()
export class AccountsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly customFields: CustomFieldsService,
  ) {}

  /** Response shape: decimals as strings, custom fields presented (formulas, archived keys dropped), hidden fields removed. */
  private async out(row: Partial<Account>) {
    const shaped = serialize(row) as Record<string, unknown>;
    const withCf = 'customFields' in shaped ? await this.customFields.present(MODULE, shaped) : shaped;
    return this.access.mask(MODULE, withCf);
  }

  async list(q: ListQuery): Promise<Page<Record<string, unknown>>> {
    const scope = await this.access.scopeWhere(MODULE, 'view', SCOPE);
    const filters = q.filter?.length
      ? buildFilter(q.filter, FILTERABLE, await this.customFields.definitions(MODULE), await this.access.hiddenFields(MODULE))
      : [];
    const where: Prisma.AccountWhereInput = {
      AND: [scope, { deletedAt: null }, q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}, ...filters],
    };
    const args: Prisma.AccountFindManyArgs = {
      where,
      ...(q.fields ? { select: { ...selectFields(q.fields, FIELDS), ...OWNER } } : { include: OWNER }),
      orderBy: orderBy(q.sort, SORTABLE),
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    };
    const rows = (await this.db.tx((tx) => tx.account.findMany(args))) as unknown as Account[];
    const page = toPage(rows, q.limit);
    return { ...page, items: await Promise.all(page.items.map((r) => this.out(r))) };
  }

  async get(id: string) {
    return this.out(await this.findVisible(id, 'view'));
  }

  async create(input: CreateAccount) {
    await this.access.assertWritable(MODULE, input);
    const p = RequestContext.principal();
    const customFields = await this.customFields.prepareForWrite(MODULE, input.customFields, null);
    const row = await this.db.tx((tx) =>
      tx.account.create({
        data: {
          ...toData({ ...input, customFields }),
          name: input.name,
          tenantId: p.tenantId,
          ownerId: input.ownerId ?? p.userId,
          createdBy: p.userId,
        },
        include: OWNER,
      }),
    );
    return this.out(row);
  }

  /** Optimistic locking: pass the version you read (If-Match); a stale version returns 409. */
  async update(id: string, input: UpdateAccount, expectedVersion?: number) {
    await this.access.assertWritable(MODULE, input);
    const current = await this.findVisible(id, 'edit');
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw AppError.conflict('STALE_VERSION', 'Someone else changed this record. Reload and try again', { currentVersion: current.version });
    }
    const customFields = await this.customFields.prepareForWrite(MODULE, input.customFields, current.customFields as StoredValues, id);
    const row = await this.db.tx(async (tx) => {
      const { count } = await tx.account.updateMany({
        where: { id, version: current.version },
        data: { ...toData({ ...input, customFields }), version: { increment: 1 } },
      });
      if (!count) throw AppError.conflict('STALE_VERSION', 'Someone else changed this record. Reload and try again');
      return tx.account.findUniqueOrThrow({ where: { id }, include: OWNER });
    });
    return this.out(row);
  }

  /** Soft delete; the recycle bin restores it. */
  async remove(id: string): Promise<void> {
    await this.access.assertCan(MODULE, 'delete');
    await this.findVisible(id, 'edit');
    const p = RequestContext.principal();
    await this.db.tx((tx) => tx.account.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: p.userId } }));
  }

  async timeline(id: string, f: TimelineFilter) {
    await this.findVisible(id, 'view');
    return this.audit.timeline(MODULE, id, f);
  }

  /** Out-of-scope and missing records both return 404, so existence is not revealed. */
  private async findVisible(id: string, mode: 'view' | 'edit'): Promise<Account> {
    const scope = await this.access.scopeWhere(MODULE, mode, SCOPE);
    const row = await this.db.tx((tx) => tx.account.findFirst({ where: { AND: [{ id, deletedAt: null }, scope] }, include: OWNER }));
    if (!row) {
      if (mode === 'edit' && (await this.isVisible(id))) {
        throw AppError.forbidden('READ_ONLY_RECORD', 'You can view this record but not change it');
      }
      throw AppError.notFound();
    }
    return row;
  }

  private async isVisible(id: string): Promise<boolean> {
    const scope = await this.access.scopeWhere(MODULE, 'view', SCOPE);
    return !!(await this.db.tx((tx) => tx.account.findFirst({ where: { AND: [{ id, deletedAt: null }, scope] }, select: { id: true } })));
  }
}
