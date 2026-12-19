import { Injectable } from '@nestjs/common';
import { Prisma, type FieldAccess, type ProfileModulePermission, type RecordScope } from '@prisma/client';
import { RequestContext, type Principal } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { isSharedModule, type ModuleAction, type ModuleName } from './catalog';

const ACTION_FLAG: Record<ModuleAction, keyof ProfileModulePermission> = {
  view: 'canView',
  create: 'canCreate',
  edit: 'canEdit',
  delete: 'canDelete',
  import: 'canImport',
  export: 'canExport',
};

/** Field names a module's records use for scope. */
export interface ScopeFields {
  ownerField: string; // 'ownerId'
  ownerRelation: string; // 'owner'
  territoryField?: string; // 'territoryId'
  idField?: string; // 'id' (default); 'recordId' for the search index
}

/**
 * Which rows a caller may see or edit, independent of how the query is written. scopeWhere() turns it
 * into Prisma, scopeSql() into SQL for the search index, so list views, search and reports cannot drift.
 */
export type ScopeSpec =
  | { all: true }
  | {
      all: false;
      ownerIds: string[];
      /** Owner's role path strictly below one of these (SUBORDINATES). */
      ownerRolesBelow: string[];
      /** Owner's role path equal to or below one of these (sharing rules). */
      ownerRoleSubtrees: string[];
      territoryIds: string[];
      recordIds: string[];
    };

type Where = Record<string, unknown>;

/** Prefix for custom field names in field permissions: 'customFields.region'. */
export const CF = 'customFields.';

/**
 * Layers 2–5 of the permission model, plus the issuing-entity check.
 * Everything is loaded once per request and cached in the request context.
 */
@Injectable()
export class AccessService {
  constructor(private readonly db: DatabaseService) {}

  // ── Layer 2: module permissions ──

  modulePermission(module: ModuleName): Promise<ProfileModulePermission | null> {
    const p = RequestContext.principal();
    return RequestContext.cached(`perm:${module}`, () =>
      this.db.tx((tx) => tx.profileModulePermission.findUnique({ where: { profileId_module: { profileId: p.profileId, module } } })),
    );
  }

  async can(module: ModuleName, action: ModuleAction): Promise<boolean> {
    const perm = await this.modulePermission(module);
    return Boolean(perm?.[ACTION_FLAG[action]]);
  }

  async assertCan(module: ModuleName, action: ModuleAction): Promise<void> {
    if (!(await this.can(module, action))) throw AppError.forbidden('MODULE_FORBIDDEN', `Your profile cannot ${action} ${module.toLowerCase()} records`);
  }

  // ── Layer 3: system permissions ──

  hasSystem(permission: string): boolean {
    return RequestContext.principal().systemPermissions.includes(permission);
  }

  // ── Layer 4: record scope ──

  /** OWN, SUBORDINATES (role path), TEAM, TERRITORY or ALL, widened by sharing rules and record shares. */
  async scopeSpec(module: ModuleName, mode: 'view' | 'edit', hasTerritory: boolean): Promise<ScopeSpec> {
    const p = RequestContext.principal();
    const perm = await this.modulePermission(module);
    const scope: RecordScope = !perm ? 'NONE' : mode === 'view' ? perm.viewScope : perm.editScope;
    if (scope === 'ALL') return { all: true };
    // Catalogue data is org-wide: viewing it is never limited to one's own records.
    if (mode === 'view' && perm?.canView && scope !== 'NONE' && isSharedModule(module)) return { all: true };

    const spec = { all: false as const, ownerIds: [] as string[], ownerRolesBelow: [] as string[], ownerRoleSubtrees: [] as string[], territoryIds: [] as string[], recordIds: [] as string[] };
    if (scope === 'NONE') return spec;
    spec.ownerIds.push(p.userId);
    // Subordinates: records owned by users in roles below this one; with peers, in this role too.
    if (scope === 'SUBORDINATES') (p.shareWithPeers ? spec.ownerRoleSubtrees : spec.ownerRolesBelow).push(p.rolePath);
    if (scope === 'TEAM') spec.ownerIds.push(...(await this.teammateIds(p)));
    if (scope === 'TERRITORY' && hasTerritory) spec.territoryIds.push(...(await this.territoryIds(p)));

    const sharing = await this.sharing(module, mode);
    spec.ownerRoleSubtrees.push(...sharing.roleSubtrees);
    spec.recordIds.push(...sharing.recordIds);
    return spec;
  }

  /** Prisma where clause for a scope. */
  async scopeWhere(module: ModuleName, mode: 'view' | 'edit', f: ScopeFields): Promise<Where> {
    const spec = await this.scopeSpec(module, mode, !!f.territoryField);
    if (spec.all) return {};
    const idField = f.idField ?? 'id';
    const branches: Where[] = [];
    if (spec.ownerIds.length) branches.push({ [f.ownerField]: { in: spec.ownerIds } });
    for (const path of spec.ownerRolesBelow) branches.push({ [f.ownerRelation]: { role: { path: { startsWith: `${path}/` } } } });
    for (const path of spec.ownerRoleSubtrees) {
      branches.push({ [f.ownerRelation]: { role: { OR: [{ path }, { path: { startsWith: `${path}/` } }] } } });
    }
    if (spec.territoryIds.length && f.territoryField) branches.push({ [f.territoryField]: { in: spec.territoryIds } });
    if (spec.recordIds.length) branches.push({ [idField]: { in: spec.recordIds } });
    return branches.length ? { OR: branches } : { [idField]: { in: [] } };
  }

  /**
   * SQL condition for a scope. `row` is the table alias holding ownerId / territoryId / recordId,
   * `role` the alias of the owner's Role row (LEFT JOINed by the caller).
   */
  scopeSql(spec: ScopeSpec, row: string, role: string): Prisma.Sql {
    if (spec.all) return Prisma.sql`TRUE`;
    const r = Prisma.raw(`"${row}"`);
    const ro = Prisma.raw(`"${role}"`);
    const parts: Prisma.Sql[] = [];
    if (spec.ownerIds.length) parts.push(Prisma.sql`${r}."ownerId" = ANY(${spec.ownerIds}::uuid[])`);
    for (const path of spec.ownerRolesBelow) parts.push(Prisma.sql`starts_with(${ro}.path, ${`${path}/`})`);
    for (const path of spec.ownerRoleSubtrees) parts.push(Prisma.sql`(${ro}.path = ${path} OR starts_with(${ro}.path, ${`${path}/`}))`);
    if (spec.territoryIds.length) parts.push(Prisma.sql`${r}."territoryId" = ANY(${spec.territoryIds}::uuid[])`);
    if (spec.recordIds.length) parts.push(Prisma.sql`${r}."recordId" = ANY(${spec.recordIds}::uuid[])`);
    return parts.length ? Prisma.sql`(${Prisma.join(parts, ' OR ')})` : Prisma.sql`FALSE`;
  }

  private teammateIds(p: Principal): Promise<string[]> {
    return RequestContext.cached('teammates', () =>
      this.db.tx(async (tx) => {
        const rows = await tx.teamMember.findMany({
          where: { team: { members: { some: { userId: p.userId } } }, userId: { not: p.userId } },
          select: { userId: true },
        });
        return [...new Set(rows.map((r) => r.userId))];
      }),
    );
  }

  private teamIds(p: Principal): Promise<string[]> {
    return RequestContext.cached('teams', () =>
      this.db.tx(async (tx) => (await tx.teamMember.findMany({ where: { userId: p.userId }, select: { teamId: true } })).map((r) => r.teamId)),
    );
  }

  private territoryIds(p: Principal): Promise<string[]> {
    return RequestContext.cached('territories', () =>
      this.db.tx(async (tx) => (await tx.userTerritory.findMany({ where: { userId: p.userId }, select: { territoryId: true } })).map((r) => r.territoryId)),
    );
  }

  private async sharing(module: ModuleName, mode: 'view' | 'edit'): Promise<{ roleSubtrees: string[]; recordIds: string[] }> {
    const p = RequestContext.principal();
    const teams = await this.teamIds(p);
    const access = mode === 'edit' ? { access: 'EDIT' as const } : {};
    return this.db.tx(async (tx) => {
      const [rules, shares] = await Promise.all([
        tx.sharingRule.findMany({ where: { module, ...access } }),
        tx.recordShare.findMany({
          where: { module, ...access, OR: [{ userId: p.userId }, ...(teams.length ? [{ teamId: { in: teams } }] : [])] },
          select: { recordId: true },
        }),
      ]);
      const roleSubtrees = rules
        .filter((rule) =>
          (rule.targetRolePath && (p.rolePath === rule.targetRolePath || p.rolePath.startsWith(`${rule.targetRolePath}/`))) ||
          (rule.targetTeamId && teams.includes(rule.targetTeamId)))
        .map((rule) => rule.sourceRolePath);
      return { roleSubtrees, recordIds: shares.map((s) => s.recordId) };
    });
  }

  // ── Layer 5: field access ──

  /** field name → access, for fields the profile restricts. Custom fields are named 'customFields.<apiName>'. */
  fieldAccess(module: ModuleName): Promise<Map<string, FieldAccess>> {
    const p = RequestContext.principal();
    return RequestContext.cached(`fields:${module}`, () =>
      this.db.tx(async (tx) => {
        const rows = await tx.profileFieldPermission.findMany({ where: { profileId: p.profileId, module } });
        return new Map(rows.map((r) => [r.field, r.access]));
      }),
    );
  }

  async hiddenFields(module: ModuleName): Promise<Set<string>> {
    const access = await this.fieldAccess(module);
    return new Set([...access].filter(([, a]) => a === 'HIDDEN').map(([f]) => f));
  }

  /** Remove HIDDEN fields (standard and custom) from one record or a list (responses, exports, webhooks). */
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T): Promise<Partial<T>>;
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T[]): Promise<Partial<T>[]>;
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T | T[]): Promise<Partial<T> | Partial<T>[]> {
    const hidden = await this.hiddenFields(module);
    const strip = (row: T): Partial<T> => (hidden.size ? (stripHidden(row, hidden) as Partial<T>) : row);
    return Array.isArray(data) ? data.map(strip) : strip(data);
  }

  /** Hidden fields removed from audit diffs on the timeline, including keys inside customFields. */
  async maskChanges(module: ModuleName, changes: unknown): Promise<unknown> {
    if (!changes || typeof changes !== 'object') return changes;
    const hidden = await this.hiddenFields(module);
    if (!hidden.size) return changes;
    const copy: Record<string, unknown> = { ...(changes as Record<string, unknown>) };
    for (const f of hidden) delete copy[f];
    const cf = copy.customFields as { old?: unknown; new?: unknown } | undefined;
    if (cf && typeof cf === 'object') {
      const side = (v: unknown) => (v && typeof v === 'object' ? stripHidden({ customFields: v as Record<string, unknown> }, hidden).customFields : v);
      const masked = { old: side(cf.old), new: side(cf.new) };
      if (JSON.stringify(masked.old) === JSON.stringify(masked.new)) delete copy.customFields;
      else copy.customFields = masked;
    }
    return copy;
  }

  /** A write that touches a READ or HIDDEN field (standard or custom) is refused with 400. */
  async assertWritable(module: ModuleName, body: Record<string, unknown>): Promise<void> {
    const access = await this.fieldAccess(module);
    const names = Object.keys(body).filter((k) => k !== 'customFields');
    const cf = body.customFields;
    if (cf && typeof cf === 'object') names.push(...Object.keys(cf).map((k) => `${CF}${k}`));
    const blocked = names.filter((k) => {
      const a = access.get(k);
      return a === 'READ' || a === 'HIDDEN';
    });
    if (blocked.length) throw AppError.badRequest('FIELD_READ_ONLY', `You cannot change: ${blocked.join(', ')}`, { fields: blocked });
  }

  // ── Issuing entities (sixth check on financial documents) ──

  async grantedEntityIds(): Promise<string[]> {
    const p = RequestContext.principal();
    return RequestContext.cached('entities', () =>
      this.db.tx(async (tx) => (await tx.userIssuingEntity.findMany({ where: { userId: p.userId }, select: { entityId: true } })).map((r) => r.entityId)),
    );
  }

  async assertEntityGranted(entityId: string): Promise<void> {
    if (!(await this.grantedEntityIds()).includes(entityId)) {
      throw AppError.forbidden('ENTITY_NOT_GRANTED', 'You cannot issue documents from this entity');
    }
  }
}

function stripHidden<T extends Record<string, unknown>>(row: T, hidden: Set<string>): T {
  const copy: Record<string, unknown> = { ...row };
  let cf: Record<string, unknown> | undefined;
  for (const f of hidden) {
    if (f.startsWith(CF)) {
      if (copy.customFields && typeof copy.customFields === 'object') {
        cf ??= { ...(copy.customFields as Record<string, unknown>) };
        delete cf[f.slice(CF.length)];
      }
    } else {
      delete copy[f];
    }
  }
  if (cf) copy.customFields = cf;
  return copy as T;
}
