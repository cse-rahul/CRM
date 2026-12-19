import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, RecordScope, FieldAccess } from '@prisma/client';
import { z } from 'zod';
import { RequestContext } from '../context/request-context';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { LayoutsService } from '../layouts/layouts';
import { moduleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';
import { MODULES, SYSTEM_PERMISSIONS, isSharedModule, type ModuleName } from './catalog';
import { RequireSystemPermission } from './decorators';

/** What each special permission allows, for the profile editor. */
export const SYSTEM_PERMISSION_INFO: Record<(typeof SYSTEM_PERMISSIONS)[number], { label: string; description: string }> = {
  'settings.manage': { label: 'Manage settings', description: 'Modules and fields, layouts, field rules, pipelines, company GSTINs and warehouses' },
  'users.manage': { label: 'Manage users', description: 'Add, edit, deactivate users and assign licences' },
  'profiles.manage': { label: 'Manage profiles and roles', description: 'Profiles, their rights, roles and the hierarchy' },
  'audit.view': { label: 'View audit log', description: 'See who changed what, across the organisation' },
  'audit.export': { label: 'Export audit log', description: 'Download the audit log' },
  'recycle.restore': { label: 'Restore deleted records', description: 'Bring back records from the recycle bin' },
  'api_keys.manage': { label: 'Manage API keys', description: 'Create and revoke API keys' },
  'invoice.cancel_irn': { label: 'Cancel e-invoice IRN', description: 'Cancel an e-invoice registered with the GST portal' },
  'gst.export': { label: 'Export GST returns', description: 'Download GSTR data' },
  'migration.run': { label: 'Run data migration', description: 'Bulk-load data from another system' },
};

const SCOPES = ['NONE', 'OWN', 'SUBORDINATES', 'TEAM', 'TERRITORY', 'ALL'] as const;
/** Modules the app has no screens for yet keep a readable name in the profile editor. */
const MODULE_NAMES: Partial<Record<ModuleName, string>> = {
  TASK: 'Tasks', CALL: 'Calls', MEETING: 'Meetings', NOTE: 'Notes', CAMPAIGN: 'Campaigns', PRICE_BOOK: 'Price books', INVENTORY: 'Inventory',
  CREDIT_NOTE: 'Credit notes', DEBIT_NOTE: 'Debit notes', PAYMENT: 'Payments', DOCUMENT: 'Documents', REPORT: 'Reports', DASHBOARD: 'Dashboards',
};
const moduleLabel = (m: ModuleName) => moduleDef(m)?.plural ?? MODULE_NAMES[m] ?? m;
/** The profile that always has every right: it cannot be changed or deleted, so nobody locks the organisation out. */
const ADMINISTRATOR = 'Administrator';
const CF = 'customFields.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The ?transferTo= of a delete: a record id, or nothing. */
const transferId = (v?: string) => {
  if (!v) return undefined;
  if (!UUID.test(v)) throw AppError.badRequest('VALIDATION_FAILED', 'transferTo must be an id', [{ path: 'transferTo', message: 'Must be an id' }]);
  return v;
};

const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'role';

/**
 * Settings → Profiles and roles. Profiles decide what people may do: per module (view, create, edit, delete,
 * import, export), whose records they see and edit, which fields they see or change, and special permissions.
 * Roles form the hierarchy: a user sees the records of users in roles below theirs when their profile says
 * "subordinates", and of peers in the same role when the role shares data with peers. Changes apply from the
 * next request: the caller's role and profile are read on every request.
 */
@Injectable()
export class AccessAdminService {
  constructor(private readonly db: DatabaseService, private readonly customFields: CustomFieldsService, private readonly layouts: LayoutsService) {}

  // ───────────── Catalog ─────────────

  /** Modules, special permissions, scopes, and each module's fields, for the profile editor. */
  async catalog() {
    const modules = await Promise.all(MODULES.map(async (m) => {
      const def = moduleDef(m);
      const shared = isSharedModule(m);
      if (!def) return { module: m, label: moduleLabel(m), shared, fields: [] };
      const [layout, defs] = await Promise.all([this.layouts.effective(m), this.customFields.definitions(m)]);
      const fields = [
        ...def.fields.filter((f) => f.section !== 'System').map((f) => ({
          key: f.name, label: layout.labels[f.name] ?? f.label,
          required: !!f.required || layout.required.has(f.name), readOnly: !!f.readOnly,
        })),
        ...defs.map((d) => ({ key: CF + d.apiName, label: d.label, required: d.required, readOnly: d.type === 'FORMULA' })),
      ];
      return { module: m, label: moduleLabel(m), shared, fields };
    }));
    return {
      modules,
      systemPermissions: SYSTEM_PERMISSIONS.map((key) => ({ key, ...SYSTEM_PERMISSION_INFO[key] })),
      scopes: SCOPES,
    };
  }

  // ───────────── Roles ─────────────

  /** Roles in hierarchy order, with their users. */
  roles() {
    return this.db.tx((tx) => tx.role.findMany({
      select: {
        id: true, name: true, path: true, parentId: true, shareWithPeers: true,
        users: { select: { id: true, name: true, email: true, status: true, profile: { select: { id: true, name: true } } }, orderBy: { name: 'asc' } },
      },
      orderBy: { path: 'asc' },
    }));
  }

  async createRole(input: z.infer<typeof RoleBody>) {
    if (!input.parentId) throw AppError.badRequest('VALIDATION_FAILED', 'Choose whom this role reports to', [{ path: 'parentId', message: 'Choose whom this role reports to' }]);
    const p = RequestContext.principal();
    await this.db.tx(async (tx) => {
      const parent = await this.role(tx, input.parentId!);
      const path = await this.freePath(tx, parent.path, slug(input.name));
      await tx.role.create({ data: { tenantId: p.tenantId, name: input.name, parentId: parent.id, path, shareWithPeers: input.shareWithPeers ?? false } });
    });
    return this.roles();
  }

  /** Rename a role, change whom it reports to (its whole branch moves with it), or share data with peers. */
  async updateRole(id: string, input: z.infer<typeof RoleBody>) {
    await this.db.tx(async (tx) => {
      const role = await this.role(tx, id);
      const data: Prisma.RoleUpdateInput = { name: input.name };
      if (input.shareWithPeers !== undefined) data.shareWithPeers = input.shareWithPeers;
      if (input.parentId !== undefined && input.parentId !== role.parentId) {
        if (!role.parentId) throw AppError.badRequest('VALIDATION_FAILED', 'The top role reports to nobody', [{ path: 'parentId', message: 'The top role reports to nobody' }]);
        if (!input.parentId) throw AppError.badRequest('VALIDATION_FAILED', 'Choose whom this role reports to', [{ path: 'parentId', message: 'Choose whom this role reports to' }]);
        const parent = await this.role(tx, input.parentId);
        if (parent.path === role.path || parent.path.startsWith(`${role.path}/`)) {
          throw AppError.badRequest('VALIDATION_FAILED', `${role.name} cannot report to ${parent.name}, which is below it`, [{ path: 'parentId', message: 'A role cannot report to a role below it' }]);
        }
        const path = await this.freePath(tx, parent.path, role.path.slice(role.path.lastIndexOf('/') + 1));
        await this.repath(tx, role.path, path);
        data.parent = { connect: { id: parent.id } };
      }
      await tx.role.update({ where: { id }, data });
    });
    return this.roles();
  }

  /** Delete a role: its users move to another role, its sub-roles report to its parent. The top role stays. */
  async deleteRole(id: string, transferTo: string | undefined) {
    await this.db.tx(async (tx) => {
      const role = await this.role(tx, id);
      if (!role.parentId) throw AppError.badRequest('VALIDATION_FAILED', 'The top role cannot be deleted', []);
      const users = await tx.user.count({ where: { roleId: id } });
      if (users) {
        if (!transferTo || transferTo === id) throw AppError.badRequest('VALIDATION_FAILED', `Choose a role for the ${users} user${users === 1 ? '' : 's'} in ${role.name}`, [{ path: 'transferTo', message: 'Choose a role for its users' }]);
        await this.role(tx, transferTo);
        await tx.user.updateMany({ where: { roleId: id }, data: { roleId: transferTo } });
      }
      const parent = await this.role(tx, role.parentId);
      for (const child of await tx.role.findMany({ where: { parentId: id } })) {
        const path = await this.freePath(tx, parent.path, child.path.slice(child.path.lastIndexOf('/') + 1));
        await this.repath(tx, child.path, path);
        await tx.role.update({ where: { id: child.id }, data: { parentId: parent.id } });
      }
      await tx.sharingRule.deleteMany({ where: { OR: [{ sourceRolePath: role.path }, { targetRolePath: role.path }] } });
      await tx.role.delete({ where: { id } });
    });
    return this.roles();
  }

  private async role(tx: Tx, id: string) {
    const role = await tx.role.findUnique({ where: { id } });
    if (!role) throw AppError.notFound('Role not found');
    return role;
  }

  /** A free path under a parent for a segment: the segment, or segment-2, -3… */
  private async freePath(tx: Tx, parentPath: string, segment: string): Promise<string> {
    for (let n = 1; ; n++) {
      const path = `${parentPath}/${segment}${n === 1 ? '' : `-${n}`}`;
      if (!(await tx.role.findFirst({ where: { path }, select: { id: true } }))) return path;
    }
  }

  /** Move a branch of the hierarchy: the role, every role below it, and sharing rules that name them. */
  private async repath(tx: Tx, from: string, to: string) {
    const swap = (col: string) => Prisma.sql`${to} || substr(${Prisma.raw(`"${col}"`)}, ${from.length + 1}::int)`;
    const inBranch = (col: string) => Prisma.sql`(${Prisma.raw(`"${col}"`)} = ${from} OR starts_with(${Prisma.raw(`"${col}"`)}, ${`${from}/`}))`;
    await tx.$executeRaw`UPDATE "Role" SET "path" = ${swap('path')} WHERE ${inBranch('path')}`;
    await tx.$executeRaw`UPDATE "SharingRule" SET "sourceRolePath" = ${swap('sourceRolePath')} WHERE ${inBranch('sourceRolePath')}`;
    await tx.$executeRaw`UPDATE "SharingRule" SET "targetRolePath" = ${swap('targetRolePath')} WHERE "targetRolePath" IS NOT NULL AND ${inBranch('targetRolePath')}`;
  }

  // ───────────── Profiles ─────────────

  profiles() {
    return this.db.tx((tx) => tx.profile.findMany({
      include: {
        modules: { orderBy: { module: 'asc' } },
        fields: { orderBy: [{ module: 'asc' }, { field: 'asc' }] },
        _count: { select: { users: true } },
      },
      orderBy: { name: 'asc' },
    }));
  }

  /** A new profile starts as a copy of another one. */
  async createProfile(input: z.infer<typeof NewProfile>) {
    const p = RequestContext.principal();
    const id = await this.db.tx(async (tx) => {
      await this.assertNameFree(tx, input.name);
      const source = await tx.profile.findUnique({ where: { id: input.cloneFrom }, include: { modules: true, fields: true } });
      if (!source) throw AppError.notFound('Profile to copy not found');
      const created = await tx.profile.create({
        data: { tenantId: p.tenantId, name: input.name, description: input.description ?? null, systemPermissions: source.systemPermissions, isSystem: false },
      });
      if (source.modules.length) {
        await tx.profileModulePermission.createMany({
          data: source.modules.map(({ id: _id, profileId: _p, ...m }) => ({ ...m, profileId: created.id })),
        });
      }
      if (source.fields.length) {
        await tx.profileFieldPermission.createMany({ data: source.fields.map(({ id: _id, profileId: _p, ...f }) => ({ ...f, profileId: created.id })) });
      }
      return created.id;
    });
    return { id, profiles: await this.profiles() };
  }

  /** Replace a profile's name, description, special permissions, module rights and field access. */
  async updateProfile(id: string, input: z.infer<typeof ProfileBody>) {
    const p = RequestContext.principal();
    const catalog = await this.catalog();
    await this.db.tx(async (tx) => {
      const profile = await tx.profile.findUnique({ where: { id } });
      if (!profile) throw AppError.notFound('Profile not found');
      if (profile.name === ADMINISTRATOR) throw AppError.forbidden('PROFILE_LOCKED', 'The Administrator profile always has every right and cannot be changed');
      if (input.name !== profile.name) await this.assertNameFree(tx, input.name);
      if (id === p.profileId && !input.systemPermissions.includes('profiles.manage')) {
        throw AppError.badRequest('VALIDATION_FAILED', 'You would lose access to profiles and roles: keep "Manage profiles and roles" on your own profile', [{ path: 'systemPermissions', message: 'Keep Manage profiles and roles' }]);
      }

      // Module rights: one row per module; a right needs View; whose records come with it.
      const seen = new Set<string>();
      const rows = input.modules.map((m, i) => {
        const at = (msg: string) => AppError.badRequest('VALIDATION_FAILED', `${moduleLabel(m.module)}: ${msg}`, [{ path: `modules.${i}`, message: msg }]);
        if (seen.has(m.module)) throw at('listed twice');
        seen.add(m.module);
        const any = m.canCreate || m.canEdit || m.canDelete || m.canImport || m.canExport;
        if (any && !m.canView) throw at('give View before other rights');
        // Catalogue modules are seen org-wide by anyone who can view them; store what is enforced.
        const viewScope: RecordScope = !m.canView ? 'NONE' : isSharedModule(m.module) ? 'ALL' : m.viewScope;
        if (m.canView && viewScope === 'NONE') throw at('choose whose records it sees');
        const edits = m.canEdit || m.canDelete;
        const editScope: RecordScope = edits ? m.editScope : 'NONE';
        if (edits && editScope === 'NONE') throw at('choose whose records it edits');
        if (edits && editScope !== viewScope && editScope !== 'OWN' && viewScope !== 'ALL') throw at('it can only edit records it can see');
        return {
          tenantId: p.tenantId, profileId: id, module: m.module, canView: m.canView, canCreate: m.canCreate, canEdit: m.canEdit,
          canDelete: m.canDelete, canImport: m.canImport, canExport: m.canExport, viewScope, editScope,
        };
      });

      // Field access: known fields only; a field the record needs (mandatory) stays editable.
      const fieldRows = input.fields.filter((f) => f.access !== 'WRITE').map((f, i) => {
        const mod = catalog.modules.find((m) => m.module === f.module);
        const field = mod?.fields.find((x) => x.key === f.field);
        if (!field) throw AppError.badRequest('VALIDATION_FAILED', `Unknown field ${f.module}.${f.field}`, [{ path: `fields.${i}`, message: 'Unknown field' }]);
        if (field.required) throw AppError.badRequest('VALIDATION_FAILED', `${moduleLabel(f.module)}: ${field.label} is mandatory, so it stays editable`, [{ path: `fields.${i}`, message: 'Mandatory fields stay editable' }]);
        return { tenantId: p.tenantId, profileId: id, module: f.module, field: f.field, access: f.access };
      });

      await tx.profile.update({ where: { id }, data: { name: input.name, description: input.description ?? null, systemPermissions: [...new Set(input.systemPermissions)] } });
      await tx.profileModulePermission.deleteMany({ where: { profileId: id } });
      if (rows.length) await tx.profileModulePermission.createMany({ data: rows });
      await tx.profileFieldPermission.deleteMany({ where: { profileId: id } });
      if (fieldRows.length) await tx.profileFieldPermission.createMany({ data: fieldRows });
    });
    return this.profiles();
  }

  /** Delete a profile you added: its users move to another profile. The starter profiles stay. */
  async deleteProfile(id: string, transferTo: string | undefined) {
    await this.db.tx(async (tx) => {
      const profile = await tx.profile.findUnique({ where: { id } });
      if (!profile) throw AppError.notFound('Profile not found');
      if (profile.isSystem) throw AppError.forbidden('PROFILE_LOCKED', `${profile.name} is a starter profile: change its rights instead`);
      const users = await tx.user.count({ where: { profileId: id } });
      if (users) {
        if (!transferTo || transferTo === id) throw AppError.badRequest('VALIDATION_FAILED', `Choose a profile for the ${users} user${users === 1 ? '' : 's'} with ${profile.name}`, [{ path: 'transferTo', message: 'Choose a profile for its users' }]);
        if (!(await tx.profile.findUnique({ where: { id: transferTo } }))) throw AppError.notFound('Profile not found');
        await tx.user.updateMany({ where: { profileId: id }, data: { profileId: transferTo } });
      }
      await tx.profile.delete({ where: { id } });
    });
    return this.profiles();
  }

  private async assertNameFree(tx: Tx, name: string) {
    const clash = await tx.profile.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
    if (clash) throw AppError.conflict('NAME_TAKEN', `There is already a profile called ${name}`);
  }
}

const RoleBody = z.object({
  name: z.string().trim().min(1, 'Name the role').max(60),
  parentId: z.string().uuid().nullable().optional(),
  shareWithPeers: z.boolean().optional(),
}).strict();
const NewProfile = z.object({
  name: z.string().trim().min(1, 'Name the profile').max(60),
  description: z.string().trim().max(200).nullable().optional(),
  cloneFrom: z.string().uuid(),
}).strict();
const ModuleRights = z.object({
  module: z.enum(MODULES),
  canView: z.boolean(), canCreate: z.boolean(), canEdit: z.boolean(), canDelete: z.boolean(), canImport: z.boolean(), canExport: z.boolean(),
  viewScope: z.nativeEnum(RecordScope), editScope: z.nativeEnum(RecordScope),
}).strict();
const ProfileBody = z.object({
  name: z.string().trim().min(1, 'Name the profile').max(60),
  description: z.string().trim().max(200).nullable().optional(),
  systemPermissions: z.array(z.enum(SYSTEM_PERMISSIONS)).max(SYSTEM_PERMISSIONS.length),
  modules: z.array(ModuleRights).max(MODULES.length),
  fields: z.array(z.object({ module: z.enum(MODULES), field: z.string().min(1).max(80), access: z.nativeEnum(FieldAccess) }).strict()).max(2000),
}).strict();

@Controller('admin/access')
@RequireSystemPermission('profiles.manage')
export class AccessAdminController {
  constructor(private readonly access: AccessAdminService) {}

  @Get('catalog') catalog() { return this.access.catalog(); }

  @Get('roles') roles() { return this.access.roles(); }
  @Post('roles') createRole(@Body(new ZodPipe(RoleBody)) body: z.infer<typeof RoleBody>) { return this.access.createRole(body); }
  @Put('roles/:id') updateRole(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RoleBody)) body: z.infer<typeof RoleBody>) { return this.access.updateRole(id, body); }
  @Delete('roles/:id') @HttpCode(200)
  deleteRole(@Param('id', ParseUUIDPipe) id: string, @Query('transferTo') transferTo?: string) { return this.access.deleteRole(id, transferId(transferTo)); }

  @Get('profiles') profiles() { return this.access.profiles(); }
  @Post('profiles') createProfile(@Body(new ZodPipe(NewProfile)) body: z.infer<typeof NewProfile>) { return this.access.createProfile(body); }
  @Put('profiles/:id') updateProfile(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ProfileBody)) body: z.infer<typeof ProfileBody>) { return this.access.updateProfile(id, body); }
  @Delete('profiles/:id') @HttpCode(200)
  deleteProfile(@Param('id', ParseUUIDPipe) id: string, @Query('transferTo') transferTo?: string) { return this.access.deleteProfile(id, transferId(transferTo)); }
}
