import type { RecordScope } from '@prisma/client';
import { MODULES, SYSTEM_PERMISSIONS, type ModuleName } from '../core/access/catalog';
import { hashPassword } from '../core/crypto/crypto';
import type { DatabaseService, Tx } from '../core/database/database.service';

const SALES: ModuleName[] = ['ACCOUNT', 'CONTACT', 'LEAD', 'DEAL', 'TASK', 'CALL', 'MEETING', 'NOTE', 'CAMPAIGN', 'QUOTE', 'SALES_ORDER', 'DOCUMENT'];
const FINANCE: ModuleName[] = ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'PAYMENT', 'SUBSCRIPTION', 'ASSET', 'VENDOR', 'PURCHASE_ORDER', 'INVENTORY'];

interface ModuleGrant {
  view?: boolean; create?: boolean; edit?: boolean; delete?: boolean; import?: boolean; export?: boolean;
  viewScope: RecordScope; editScope: RecordScope;
}

interface ProfileSpec {
  name: string;
  description: string;
  systemPermissions: string[];
  modules: Partial<Record<ModuleName, ModuleGrant>>;
  hiddenFields?: Partial<Record<ModuleName, string[]>>;
  readOnlyFields?: Partial<Record<ModuleName, string[]>>;
}

const crud = (scope: RecordScope, io = true): ModuleGrant => ({
  view: true, create: true, edit: true, delete: true, import: io, export: io, viewScope: scope, editScope: scope,
});
const viewOnly = (scope: RecordScope, exp = false): ModuleGrant => ({ view: true, export: exp, viewScope: scope, editScope: 'NONE' });
const each = (mods: readonly ModuleName[], g: ModuleGrant) => Object.fromEntries(mods.map((m) => [m, g]));

/** The starter profiles from the design pack. Admins edit them or add more in Settings. */
export const STARTER_PROFILES: ProfileSpec[] = [
  {
    name: 'Administrator',
    description: 'All modules, all system permissions',
    systemPermissions: [...SYSTEM_PERMISSIONS],
    modules: each(MODULES, crud('ALL')),
  },
  {
    name: 'Sales Manager',
    description: 'CRUD on sales modules for their team below them; may issue quotes',
    systemPermissions: [],
    modules: {
      ...each(SALES, crud('SUBORDINATES')), PRODUCT: viewOnly('ALL'), PRICE_BOOK: viewOnly('ALL'),
      SUBSCRIPTION: viewOnly('SUBORDINATES'), ASSET: viewOnly('ALL'), INVENTORY: viewOnly('ALL'), VENDOR: viewOnly('ALL'),
    },
  },
  {
    name: 'Sales Executive',
    description: 'CRUD on own records; cannot see cost, margin or credit terms',
    systemPermissions: [],
    modules: {
      ...each(SALES, crud('OWN', false)), PRODUCT: viewOnly('ALL'), PRICE_BOOK: viewOnly('ALL'),
      SUBSCRIPTION: viewOnly('OWN'), ASSET: viewOnly('ALL'), INVENTORY: viewOnly('ALL'),
    },
    hiddenFields: { ACCOUNT: ['creditLimit'] },
  },
  {
    name: 'Finance',
    description: 'Invoices, notes, payments and GST reports across the company; read-only deals',
    systemPermissions: ['invoice.cancel_irn', 'gst.export', 'audit.view'],
    modules: { ...each(FINANCE, crud('ALL')), ACCOUNT: { ...crud('ALL'), create: false, delete: false }, DEAL: viewOnly('ALL', true), QUOTE: viewOnly('ALL', true), SALES_ORDER: viewOnly('ALL', true) },
  },
  {
    name: 'Read Only',
    description: 'View everything; export denied by default',
    systemPermissions: [],
    modules: each(MODULES, viewOnly('ALL')),
  },
];

export const STARTER_ROLES = [
  { path: 'ceo', name: 'CEO' },
  { path: 'ceo/sales', name: 'Sales Manager' },
  { path: 'ceo/sales/exec', name: 'Sales Executive' },
  { path: 'ceo/finance', name: 'Finance' },
] as const;

export interface ProvisionResult {
  tenantId: string;
  roles: Record<string, string>; // path → id
  profiles: Record<string, string>; // name → id
}

/** Deal stages every new organisation starts with; admins change them in Settings → Pipelines. */
const STARTER_STAGES = [
  { name: 'Qualification', kind: 'OPEN', probability: 10 },
  { name: 'Needs analysis', kind: 'OPEN', probability: 20 },
  { name: 'Proposal / price quote', kind: 'OPEN', probability: 50 },
  { name: 'Negotiation / review', kind: 'OPEN', probability: 75 },
  { name: 'Closed won', kind: 'WON', probability: 100 },
  { name: 'Closed lost', kind: 'LOST', probability: 0 },
];

/** Create a tenant with settings, roles, starter profiles and a sales pipeline. Idempotent on the slug. */
export async function provisionTenant(db: DatabaseService, slug: string, name: string): Promise<ProvisionResult> {
  const tenant =
    (await db.client.tenant.findUnique({ where: { slug } })) ?? (await db.client.tenant.create({ data: { slug, name } }));

  return db.tx(async (tx) => {
    await tx.orgSettings.upsert({ where: { tenantId: tenant.id }, create: { tenantId: tenant.id }, update: {} });

    const roles: Record<string, string> = {};
    for (const r of STARTER_ROLES) {
      const parentPath = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : null;
      const row = await tx.role.upsert({
        where: { tenantId_path: { tenantId: tenant.id, path: r.path } },
        create: { tenantId: tenant.id, path: r.path, name: r.name, parentId: parentPath ? roles[parentPath] : null },
        update: {},
      });
      roles[r.path] = row.id;
    }

    const profiles: Record<string, string> = {};
    for (const spec of STARTER_PROFILES) profiles[spec.name] = await upsertProfile(tx, tenant.id, spec);

    if (!(await tx.pipeline.count())) {
      const pipeline = await tx.pipeline.create({ data: { tenantId: tenant.id, name: 'Sales pipeline', isDefault: true } });
      await tx.pipelineStage.createMany({
        data: STARTER_STAGES.map((st, i) => ({ ...st, tenantId: tenant.id, pipelineId: pipeline.id, sortOrder: i + 1 })),
      });
    }
    if (!(await tx.warehouse.count())) {
      await tx.warehouse.create({ data: { tenantId: tenant.id, name: 'Main warehouse', code: 'MAIN', isDefault: true } });
    }
    return { tenantId: tenant.id, roles, profiles };
  }, { tenantId: tenant.id });
}

async function upsertProfile(tx: Tx, tenantId: string, spec: ProfileSpec): Promise<string> {
  const existing = await tx.profile.findUnique({ where: { tenantId_name: { tenantId, name: spec.name } } });
  if (existing) return existing.id;
  const profile = await tx.profile.create({
    data: { tenantId, name: spec.name, description: spec.description, systemPermissions: spec.systemPermissions, isSystem: true },
  });
  await tx.profileModulePermission.createMany({
    data: Object.entries(spec.modules).map(([module, g]) => ({
      tenantId, profileId: profile.id, module,
      canView: !!g.view, canCreate: !!g.create, canEdit: !!g.edit, canDelete: !!g.delete,
      canImport: !!g.import, canExport: !!g.export, viewScope: g.viewScope, editScope: g.editScope,
    })),
  });
  const fieldRows = [
    ...Object.entries(spec.hiddenFields ?? {}).flatMap(([module, fields]) => fields.map((field) => ({ module, field, access: 'HIDDEN' as const }))),
    ...Object.entries(spec.readOnlyFields ?? {}).flatMap(([module, fields]) => fields.map((field) => ({ module, field, access: 'READ' as const }))),
  ];
  if (fieldRows.length) {
    await tx.profileFieldPermission.createMany({ data: fieldRows.map((r) => ({ ...r, tenantId, profileId: profile.id })) });
  }
  return profile.id;
}

export async function createUser(
  db: DatabaseService,
  tenantId: string,
  u: { email: string; name: string; password: string; roleId: string; profileId: string },
) {
  const passwordHash = await hashPassword(u.password);
  return db.tx(
    (tx) =>
      tx.user.create({
        data: { tenantId, email: u.email.toLowerCase(), name: u.name, roleId: u.roleId, profileId: u.profileId, passwordHash, passwordChangedAt: new Date() },
      }),
    { tenantId },
  );
}
