import type { ModuleName } from '../access/catalog';
import { AccessService } from '../access/access.service';
import { DatabaseService } from '../database/database.service';
import { delegateOf, RecordsService } from '../records/records.service';
import { moduleDef } from '../records/module-def';
import { fail, ok, type Parsed } from './values';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Turns what a spreadsheet says ("Acme Ltd", "AC-000012", "priya@acme.in") into the id of a record or user the
 * importing person can see. A name that fits two records is an error, never a guess. Answers are cached for the
 * import, so a file with 5,000 rows for the same account asks the database once.
 */
export class LookupResolver {
  private readonly cache = new Map<string, Parsed<string>>();

  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly access: AccessService,
  ) {}

  async resolve(target: string, raw: string, label: string, ctx: { pipelineId?: string | null } = {}): Promise<Parsed<string>> {
    const value = raw.trim();
    const key = `${target}|${target === 'PIPELINE_STAGE' ? ctx.pipelineId ?? '' : ''}|${value.toLowerCase()}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const result = await this.find(target, value, label, ctx);
    this.cache.set(key, result);
    return result;
  }

  private one(ids: string[], label: string, value: string, hint: string): Parsed<string> {
    if (ids.length === 1) return ok(ids[0]!);
    if (!ids.length) return fail(`${label}: no ${hint} "${value}" that you can see`);
    return fail(`${label}: ${ids.length} ${hint}s match "${value}". Use the Record ID to pick one`);
  }

  private async find(target: string, value: string, label: string, ctx: { pipelineId?: string | null }): Promise<Parsed<string>> {
    if (UUID.test(value)) {
      return (await this.records.lookupExists(target, value)) ? ok(value.toLowerCase()) : fail(`${label}: no record with id ${value} that you can see`);
    }
    const ci = { equals: value, mode: 'insensitive' as const };
    return this.db.tx(async (tx) => {
      switch (target) {
        case 'USER': {
          const where = value.includes('@') ? { email: ci } : { name: ci };
          const users = await tx.user.findMany({ where: { ...where, status: 'ACTIVE' }, select: { id: true }, take: 3 });
          return this.one(users.map((u) => u.id), label, value, 'active user');
        }
        case 'TERRITORY':
          return this.one((await tx.territory.findMany({ where: { name: ci }, select: { id: true }, take: 3 })).map((r) => r.id), label, value, 'territory');
        case 'PIPELINE':
          return this.one((await tx.pipeline.findMany({ where: { name: ci }, select: { id: true }, take: 3 })).map((r) => r.id), label, value, 'pipeline');
        case 'PIPELINE_STAGE': {
          // A stage belongs to a pipeline: the row's, the deal's, or the organisation's default.
          const pipelineId = ctx.pipelineId
            ?? (await tx.pipeline.findFirst({ where: { isDefault: true }, select: { id: true } }))?.id
            ?? (await tx.pipeline.findFirst({ orderBy: { sortOrder: 'asc' }, select: { id: true } }))?.id;
          if (!pipelineId) return fail(`${label}: create a pipeline in Settings first`);
          const stages = await tx.pipelineStage.findMany({ where: { pipelineId, name: ci }, select: { id: true }, take: 3 });
          return this.one(stages.map((s) => s.id), label, value, 'stage in this pipeline');
        }
        case 'WAREHOUSE': {
          const rows = await tx.warehouse.findMany({ where: { isActive: true, OR: [{ name: ci }, { code: ci }] }, select: { id: true }, take: 3 });
          return this.one(rows.map((r) => r.id), label, value, 'warehouse');
        }
        case 'CLOUD_TENANT': {
          const v = value.trim().toLowerCase();
          const rows = await tx.cloudTenant.findMany({
            where: { isActive: true, OR: [{ primaryDomain: v }, { customDomains: { has: v } }, ...(/^[0-9a-f-]{36}$/.test(v) ? [{ directoryId: v }] : [])] }, select: { id: true }, take: 3,
          });
          return this.one(rows.map((r) => r.id), label, value, 'Microsoft tenant');
        }
        case 'ISSUING_ENTITY': {
          const granted = await this.access.grantedEntityIds();
          const rows = await tx.issuingEntity.findMany({
            where: { id: { in: granted }, isActive: true, OR: [{ code: ci }, { gstin: { equals: value.toUpperCase() } }] }, select: { id: true }, take: 3,
          });
          return this.one(rows.map((r) => r.id), label, value, 'issuing GSTIN');
        }
        default: {
          const def = moduleDef(target as ModuleName);
          if (!def || !(await this.access.can(def.module, 'view'))) return fail(`${label}: you cannot see ${def?.plural.toLowerCase() ?? 'these records'}`);
          const scope = await this.records.whereFor(def.module, {});
          const d = delegateOf(tx, def);
          // The Record ID first: it is unique. Then the record's name (its first title field).
          const byId = await d.findMany({ where: { AND: [scope, { recordNo: ci }] }, select: { id: true }, take: 2 });
          if (byId.length === 1) return ok(byId[0]!.id as string);
          const title = def.titleFields[0]!;
          const byName = await d.findMany({ where: { AND: [scope, { [title]: ci }] }, select: { id: true }, take: 3 });
          return this.one(byName.map((r) => r.id as string), label, value, def.label.toLowerCase());
        }
      }
    });
  }
}
