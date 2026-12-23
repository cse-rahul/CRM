import { Injectable } from '@nestjs/common';
import { AccessService, type ScopeFields } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { AuditService, type TimelineFilter } from '../audit/audit.service';
import { RequestContext } from '../context/request-context';
import { buildFilter, type FieldKind } from '../crud/filter';
import { orderBy, toPage, type ListQuery, type Page } from '../crud/list-query';
import { CustomFieldsService, type StoredValues } from '../custom-fields/custom-fields.service';
import { DatabaseService, type Tx } from '../database/database.service';
import { FieldRulesService } from '../rules/field-rules';
import { LayoutsService } from '../layouts/layouts';
import { AppError } from '../errors/app-error';
import { filterKind, isSortable, serialize, toData } from './fields';
import { lookupDisplay, moduleDef, type ModuleDef, type WriteContext } from './module-def';

type Row = Record<string, unknown>;

/** The Prisma model API the engine uses, so every module goes through the same calls. */
interface Delegate {
  findMany(args: unknown): Promise<Row[]>;
  findFirst(args: unknown): Promise<Row | null>;
  findUniqueOrThrow(args: unknown): Promise<Row>;
  count(args: unknown): Promise<number>;
  create(args: unknown): Promise<Row>;
  update(args: unknown): Promise<Row>;
  updateMany(args: unknown): Promise<{ count: number }>;
}

export function delegateOf(tx: Tx, def: ModuleDef): Delegate {
  return (tx as unknown as Record<string, Delegate>)[def.delegate]!;
}

const stale = () => AppError.conflict('STALE_VERSION', 'Someone else changed this record. Reload and try again');
const fieldError = (path: string, message: string) =>
  AppError.badRequest('VALIDATION_FAILED', `${path}: ${message}`, [{ path, message }]);

/**
 * Generic list / read / create / update / delete for every business module. Scope (layer 4) and field
 * access (layer 5) come from AccessService, custom fields from CustomFieldsService, and audit rows from
 * the database trigger, so a module only supplies its field definitions and hooks.
 */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly customFields: CustomFieldsService,
    private readonly rules: FieldRulesService,
    private readonly layouts: LayoutsService,
  ) {}

  def(module: ModuleName): ModuleDef {
    const d = moduleDef(module);
    if (!d) throw AppError.notFound(`Unknown module ${module}`);
    return d;
  }

  private scopeFields(def: ModuleDef): ScopeFields {
    return { ownerField: 'ownerId', ownerRelation: 'owner', ...(def.territory ? { territoryField: 'territoryId' } : {}) };
  }

  /** Every lookup comes back with its target's id and display fields: { account: { id, name } }. */
  includes(def: ModuleDef, only?: Set<string>): Record<string, unknown> {
    const inc: Record<string, unknown> = {};
    for (const f of def.fields) {
      if (f.type !== 'lookup' || !f.lookup) continue;
      if (only && !only.has(f.name) && f.name !== 'ownerId') continue;
      inc[f.lookup.relation] = { select: Object.fromEntries(['id', ...lookupDisplay(f.lookup.module)].map((k) => [k, true])) };
    }
    return inc;
  }

  /** Response shape: decimals as strings, custom fields presented, hidden fields (and their lookups) removed. */
  async out(def: ModuleDef, row: Row, tx?: Tx, detail = false): Promise<Row> {
    let shaped = serialize(def.fields, row);
    if (detail && def.hooks?.detail && tx) shaped = { ...shaped, ...(await def.hooks.detail(tx, row)) };
    if ('customFields' in shaped) shaped = await this.customFields.present(def.module, shaped);
    const masked = (await this.access.mask(def.module, shaped)) as Row;
    for (const f of def.fields) {
      if (f.lookup && !(f.name in masked) && f.name in shaped) delete masked[f.lookup.relation];
    }
    return masked;
  }

  /**
   * The rows a list shows: the caller's view scope, live records, quick search and filters. Exports and imports use
   * the same, so a file never holds a record its owner could not see in the list.
   */
  async whereFor(module: ModuleName, q: Pick<ListQuery, 'q' | 'filter'>, mode: 'view' | 'edit' = 'view'): Promise<Row> {
    const def = this.def(module);
    const scope = await this.access.scopeWhere(module, mode, this.scopeFields(def));
    const kinds: Record<string, FieldKind> = {};
    for (const f of def.fields) {
      const k = filterKind(f);
      if (k) kinds[f.name] = k;
    }
    const filters = q.filter?.length
      ? buildFilter(q.filter, kinds, await this.customFields.definitions(module), await this.access.hiddenFields(module))
      : [];
    const quick = q.q
      ? { OR: def.searchFields.map((f) => ({ [f]: { contains: q.q, mode: 'insensitive' } })) }
      : {};
    return { AND: [scope, { deletedAt: null }, quick, ...filters] };
  }

  async list(module: ModuleName, q: ListQuery): Promise<Page<Row> & { total?: number }> {
    const def = this.def(module);
    const where = await this.whereFor(module, q);

    let shape: Record<string, unknown>;
    if (q.fields) {
      const allowed = new Set(def.fields.map((f) => f.name).concat('customFields'));
      const chosen = new Set(q.fields.split(',').filter((f) => allowed.has(f)));
      shape = {
        select: {
          id: true, version: true,
          ...Object.fromEntries([...chosen].map((f) => [f, true])),
          ...this.includes(def, chosen),
        },
      };
    } else {
      shape = { include: this.includes(def) };
    }
    const sortable = def.fields.filter(isSortable).map((f) => f.name);
    const paging = q.offset !== undefined
      ? { skip: q.offset }
      : q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {};

    const [rows, total] = await this.db.tx(async (tx) => {
      const d = delegateOf(tx, def);
      return Promise.all([
        d.findMany({ where, ...shape, orderBy: orderBy(q.sort, sortable, def.defaultSort), take: q.limit + 1, ...paging }),
        q.count ? d.count({ where }) : Promise.resolve(undefined),
      ]);
    });
    const page = toPage(rows as (Row & { id: string })[], q.limit);
    const items = await Promise.all(page.items.map((r) => this.out(def, r)));
    return { ...page, items, ...(total !== undefined ? { total } : {}) };
  }

  async get(module: ModuleName, id: string): Promise<Row> {
    const def = this.def(module);
    return this.db.tx(async (tx) => this.out(def, await this.findVisible(def, id, 'view'), tx, true));
  }

  /**
   * `opts.ownerFrom`: a record made from another (lead → account/contact/deal, quote → order → invoice,
   * order → purchase order or licence add-on, deal → upsell/cross-sell/renewal deal and quote) belongs to the
   * original record's owner, whoever does the work, while that owner is an active user. Only a manual change
   * of owner moves it; a record created directly belongs to its creator.
   */
  async create(module: ModuleName, input: Row, opts: { ownerFrom?: string | null } = {}): Promise<Row> {
    const def = this.def(module);
    await this.access.assertWritable(module, input);
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      await this.checkLookups(def, input);
      if (opts.ownerFrom && input.ownerId === undefined) {
        const owner = await tx.user.findFirst({ where: { id: opts.ownerFrom, status: 'ACTIVE' }, select: { id: true } });
        if (owner) input = { ...input, ownerId: owner.id };
      }
      const customFields = await this.customFields.prepareForWrite(module, input.customFields as StoredValues | undefined, null);
      const ctx: WriteContext = {
        tx, mode: 'create', input, existing: null,
        data: { ...toData(def.fields, input), customFields, tenantId: p.tenantId, ownerId: input.ownerId ?? p.userId, createdBy: p.userId },
      };
      await def.hooks?.beforeWrite?.(ctx);
      await this.rules.enforce(module, ctx);
      await this.layouts.enforce(tx, module, ctx.data, undefined, null, opts.ownerFrom !== undefined);
      const created = await delegateOf(tx, def).create({ data: ctx.data, select: { id: true } });
      await def.hooks?.afterWrite?.({ ...ctx, id: created.id as string });
      const row = await delegateOf(tx, def).findUniqueOrThrow({ where: { id: created.id }, include: this.includes(def) });
      return this.out(def, row, tx, true);
    });
  }

  /** Optimistic locking: pass the version you read (If-Match); a stale version returns 409. */
  async update(module: ModuleName, id: string, input: Row, expectedVersion?: number): Promise<Row> {
    const def = this.def(module);
    await this.access.assertWritable(module, input);
    return this.db.tx(async (tx) => {
      const current = await this.findVisible(def, id, 'edit');
      if (expectedVersion !== undefined && expectedVersion !== current.version) {
        throw AppError.conflict('STALE_VERSION', 'Someone else changed this record. Reload and try again', { currentVersion: current.version });
      }
      await this.checkLookups(def, input);
      const customFields = await this.customFields.prepareForWrite(
        module, input.customFields as StoredValues | undefined, current.customFields as StoredValues, id,
      );
      const data = toData(def.fields, input);
      if (customFields !== undefined) data.customFields = customFields;
      const ctx: WriteContext = { tx, mode: 'update', input, existing: current, data };
      await def.hooks?.beforeWrite?.(ctx);
      await this.rules.enforce(module, ctx);
      await this.layouts.enforce(tx, module, ctx.data, id, current);
      const { count } = await delegateOf(tx, def).updateMany({
        where: { id, version: current.version },
        data: { ...ctx.data, version: { increment: 1 } },
      });
      if (!count) throw stale();
      await def.hooks?.afterWrite?.({ ...ctx, id });
      const row = await delegateOf(tx, def).findUniqueOrThrow({ where: { id }, include: this.includes(def) });
      return this.out(def, row, tx, true);
    });
  }

  /** Soft delete; the recycle bin restores it. */
  async remove(module: ModuleName, id: string): Promise<void> {
    const def = this.def(module);
    await this.access.assertCan(module, 'delete');
    const p = RequestContext.principal();
    await this.db.tx(async (tx) => {
      const row = await this.findVisible(def, id, 'edit');
      await def.hooks?.beforeDelete?.(tx, row);
      await delegateOf(tx, def).update({ where: { id }, data: { deletedAt: new Date(), deletedBy: p.userId } });
    });
  }

  async timeline(module: ModuleName, id: string, f: TimelineFilter) {
    const def = this.def(module);
    await this.findVisible(def, id, 'view');
    return this.audit.timeline(module, id, f);
  }

  /** Out-of-scope and missing records both return 404, so existence is not revealed. */
  async findVisible(def: ModuleDef, id: string, mode: 'view' | 'edit'): Promise<Row> {
    const scope = await this.access.scopeWhere(def.module, mode, this.scopeFields(def));
    const row = await this.db.tx((tx) =>
      delegateOf(tx, def).findFirst({ where: { AND: [{ id, deletedAt: null }, scope] }, include: this.includes(def) }),
    );
    if (!row) {
      if (mode === 'edit' && (await this.isVisible(def.module, id))) {
        throw AppError.forbidden('READ_ONLY_RECORD', 'You can view this record but not change it');
      }
      throw AppError.notFound();
    }
    return row;
  }

  async isVisible(module: ModuleName, id: string): Promise<boolean> {
    const def = this.def(module);
    if (!(await this.access.can(module, 'view'))) return false;
    const scope = await this.access.scopeWhere(module, 'view', this.scopeFields(def));
    return !!(await this.db.tx((tx) => delegateOf(tx, def).findFirst({ where: { AND: [{ id, deletedAt: null }, scope] }, select: { id: true } })));
  }

  /** A lookup may only point at a record the caller can see (or an active user, a granted GSTIN…). */
  private async checkLookups(def: ModuleDef, input: Row): Promise<void> {
    for (const f of def.fields) {
      const id = input[f.name];
      if (f.type !== 'lookup' || !f.lookup || typeof id !== 'string') continue;
      if (!(await this.lookupExists(f.lookup.module, id))) throw fieldError(f.name, `No ${f.label.toLowerCase()} with this id that you can see`);
    }
  }

  async lookupExists(target: string, id: string): Promise<boolean> {
    return this.db.tx(async (tx) => {
      switch (target) {
        case 'USER': return (await tx.user.count({ where: { id, status: 'ACTIVE' } })) > 0;
        case 'TERRITORY': return (await tx.territory.count({ where: { id } })) > 0;
        case 'PIPELINE': return (await tx.pipeline.count({ where: { id } })) > 0;
        case 'WAREHOUSE': return (await tx.warehouse.count({ where: { id, isActive: true } })) > 0;
        case 'CLOUD_TENANT': {
          const t = await tx.cloudTenant.findUnique({ where: { id }, select: { accountId: true, isActive: true } });
          return !!t?.isActive && this.isVisible('ACCOUNT', t.accountId);
        }
        case 'PIPELINE_STAGE': return (await tx.pipelineStage.count({ where: { id } })) > 0;
        case 'ISSUING_ENTITY':
          return (await this.access.grantedEntityIds()).includes(id) && (await tx.issuingEntity.count({ where: { id, isActive: true } })) > 0;
        default:
          return this.isVisible(target as ModuleName, id);
      }
    });
  }
}
