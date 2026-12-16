import { Injectable } from '@nestjs/common';
import type { FieldAccess, ProfileModulePermission, RecordScope } from '@prisma/client';
import { RequestContext, type Principal } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import type { ModuleAction, ModuleName } from './catalog';

const ACTION_FLAG: Record<ModuleAction, keyof ProfileModulePermission> = {
  view: 'canView',
  create: 'canCreate',
  edit: 'canEdit',
  delete: 'canDelete',
  import: 'canImport',
  export: 'canExport',
};

/** Prisma `where` fragments for record scope. Modules with an owner and territory use these field names. */
export interface ScopeFields {
  ownerField: string; // 'ownerId'
  ownerRelation: string; // 'owner'
  territoryField?: string; // 'territoryId'
}

type Where = Record<string, unknown>;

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

  /**
   * A Prisma where clause limiting rows to those the caller may view or edit.
   * OWN, SUBORDINATES (role path), TEAM, TERRITORY, ALL; OR-ed with sharing rules and manual record shares.
   */
  async scopeWhere(module: ModuleName, mode: 'view' | 'edit', f: ScopeFields): Promise<Where> {
    const p = RequestContext.principal();
    const perm = await this.modulePermission(module);
    const scope: RecordScope = !perm ? 'NONE' : mode === 'view' ? perm.viewScope : perm.editScope;
    if (scope === 'ALL') return {};

    const own: Where = { [f.ownerField]: p.userId };
    const branches: Where[] = [];
    switch (scope) {
      case 'OWN':
        branches.push(own);
        break;
      case 'SUBORDINATES':
        branches.push(own, { [f.ownerRelation]: { role: { path: { startsWith: `${p.rolePath}/` } } } });
        break;
      case 'TEAM': {
        const mates = await this.teammateIds(p);
        branches.push({ [f.ownerField]: { in: [p.userId, ...mates] } });
        break;
      }
      case 'TERRITORY': {
        branches.push(own);
        if (f.territoryField) branches.push({ [f.territoryField]: { in: await this.territoryIds(p) } });
        break;
      }
      case 'NONE':
        break;
    }

    if (scope !== 'NONE') branches.push(...(await this.sharingBranches(module, mode, f)));
    return branches.length ? { OR: branches } : { id: { in: [] } };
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

  private async sharingBranches(module: ModuleName, mode: 'view' | 'edit', f: ScopeFields): Promise<Where[]> {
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
      const out: Where[] = [];
      for (const rule of rules) {
        const toMe =
          (rule.targetRolePath && (p.rolePath === rule.targetRolePath || p.rolePath.startsWith(`${rule.targetRolePath}/`))) ||
          (rule.targetTeamId && teams.includes(rule.targetTeamId));
        if (!toMe) continue;
        out.push({
          [f.ownerRelation]: { role: { OR: [{ path: rule.sourceRolePath }, { path: { startsWith: `${rule.sourceRolePath}/` } }] } },
        });
      }
      if (shares.length) out.push({ id: { in: shares.map((s) => s.recordId) } });
      return out;
    });
  }

  // ── Layer 5: field access ──

  fieldAccess(module: ModuleName): Promise<Map<string, FieldAccess>> {
    const p = RequestContext.principal();
    return RequestContext.cached(`fields:${module}`, () =>
      this.db.tx(async (tx) => {
        const rows = await tx.profileFieldPermission.findMany({ where: { profileId: p.profileId, module } });
        return new Map(rows.map((r) => [r.field, r.access]));
      }),
    );
  }

  /** Remove HIDDEN fields from one record or a list (responses, exports, webhooks). */
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T): Promise<Partial<T>>;
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T[]): Promise<Partial<T>[]>;
  async mask<T extends Record<string, unknown>>(module: ModuleName, data: T | T[]): Promise<Partial<T> | Partial<T>[]> {
    const access = await this.fieldAccess(module);
    const hidden = [...access].filter(([, a]) => a === 'HIDDEN').map(([f]) => f);
    const strip = (row: T): Partial<T> => {
      if (!hidden.length) return row;
      const copy: Record<string, unknown> = { ...row };
      for (const f of hidden) delete copy[f];
      return copy as Partial<T>;
    };
    return Array.isArray(data) ? data.map(strip) : strip(data);
  }

  /** Hidden fields removed from audit diffs on the timeline. */
  async maskChanges(module: ModuleName, changes: unknown): Promise<unknown> {
    if (!changes || typeof changes !== 'object') return changes;
    const access = await this.fieldAccess(module);
    const copy: Record<string, unknown> = { ...(changes as Record<string, unknown>) };
    for (const [f, a] of access) if (a === 'HIDDEN') delete copy[f];
    return copy;
  }

  /** A write that touches a READ or HIDDEN field is refused with 400. */
  async assertWritable(module: ModuleName, body: Record<string, unknown>): Promise<void> {
    const access = await this.fieldAccess(module);
    const blocked = Object.keys(body).filter((k) => {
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
