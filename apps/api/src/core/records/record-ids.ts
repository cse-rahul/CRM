import { Body, Controller, Get, Injectable, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { RequireSystemPermission } from '../access/decorators';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequestContext } from '../context/request-context';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { ZodPipe } from '../validation/zod';
import { allModuleDefs, moduleDef } from './module-def';

/** The prefixes the database trigger starts each organisation with (migration 20270107000000 uses the same). */
export const DEFAULT_RECORD_PREFIX: Partial<Record<ModuleName, string>> = {
  LEAD: 'LD-', CONTACT: 'CT-', ACCOUNT: 'AC-', DEAL: 'DL-', PRODUCT: 'PD-', QUOTE: 'QT-', SALES_ORDER: 'SO-',
  INVOICE: 'IN-', VENDOR: 'VN-', PURCHASE_ORDER: 'PO-', ASSET: 'SN-', TASK: 'TK-', MEETING: 'MT-', CALL: 'CL-',
};
export const DEFAULT_PADDING = 6;

/** What the trigger writes: prefix, then the number padded to at least `padding` digits (never cut). */
export function formatRecordNo(prefix: string, padding: number, seq: number): string {
  const digits = String(seq);
  return prefix + (digits.length >= padding ? digits : digits.padStart(padding, '0'));
}

/** Upper-case letters, digits, - _ /; starts with a letter, ends with a non-digit (so the number reads as one). */
export const RecordPrefix = z.string().trim().toUpperCase()
  .regex(/^[A-Z][A-Z0-9_/-]{0,9}$/, 'Use 1 to 10 letters, digits or - _ /, starting with a letter')
  .refine((p) => !/\d$/.test(p), 'End the prefix with a letter or a symbol such as -, so the number after it reads clearly');

const SaveBody = z.object({
  prefix: RecordPrefix,
  padding: z.number().int().min(3).max(10),
  /** Optional: move the counter forward (to continue a numbering from another system). Never backwards. */
  nextNumber: z.number().int().min(1).max(2_000_000_000).optional(),
}).strict();
type SaveBody = z.infer<typeof SaveBody>;

interface SequenceRow { module: string; prefix: string; padding: number; nextSeq: number }

/**
 * Settings → Record IDs: the prefix, minimum digits and next number of each module's Record ID. Records keep the
 * ID they were given; a change applies to records created from then on. The numbers themselves are taken by the
 * record_no database trigger, in the inserting transaction.
 */
@Injectable()
export class RecordIdsService {
  constructor(private readonly db: DatabaseService) {}

  async list() {
    const rows = await this.db.tx((tx) => tx.recordSequence.findMany());
    const byModule = new Map(rows.map((r) => [r.module, r]));
    return allModuleDefs()
      .filter((d) => DEFAULT_RECORD_PREFIX[d.module])
      .map((d) => {
        const r = byModule.get(d.module);
        const prefix = r?.prefix ?? DEFAULT_RECORD_PREFIX[d.module]!;
        const padding = r?.padding ?? DEFAULT_PADDING;
        const nextSeq = r?.nextSeq ?? 1;
        return {
          module: d.module, label: d.label, plural: d.plural, prefix, padding, nextNumber: nextSeq,
          next: formatRecordNo(prefix, padding, nextSeq),
          issued: nextSeq - 1,
        };
      });
  }

  async save(module: ModuleName, body: SaveBody) {
    if (!moduleDef(module) || !DEFAULT_RECORD_PREFIX[module]) throw AppError.notFound('This module has no Record IDs');
    const tenantId = RequestContext.principal().tenantId;
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, tenantId, module);
      const others = await tx.recordSequence.findMany({ where: { module: { not: module } } });
      const taken = new Map<string, string>();
      for (const d of allModuleDefs()) {
        if (d.module === module || !DEFAULT_RECORD_PREFIX[d.module]) continue;
        taken.set(others.find((o) => o.module === d.module)?.prefix ?? DEFAULT_RECORD_PREFIX[d.module]!, d.plural);
      }
      const clash = taken.get(body.prefix);
      if (clash) {
        throw AppError.badRequest('VALIDATION_FAILED', `${clash} already use the prefix ${body.prefix}. Each module needs its own, so an ID tells you what it is`,
          [{ path: 'prefix', message: `${clash} already use this prefix` }]);
      }
      if (body.nextNumber !== undefined && body.nextNumber < current.nextSeq) {
        throw AppError.badRequest('VALIDATION_FAILED', `The next number can only move forward: ${current.nextSeq - 1} IDs have been given already`,
          [{ path: 'nextNumber', message: `At least ${current.nextSeq}` }]);
      }
      await tx.recordSequence.update({
        where: { tenantId_module: { tenantId, module } },
        data: { prefix: body.prefix, padding: body.padding, ...(body.nextNumber !== undefined ? { nextSeq: body.nextNumber } : {}) },
      });
    });
    return (await this.list()).find((r) => r.module === module)!;
  }

  /** The module's counter row, created with the defaults if no record has been made yet, locked for this transaction. */
  private async lock(tx: Tx, tenantId: string, module: ModuleName): Promise<SequenceRow> {
    await tx.$executeRaw`
      INSERT INTO "RecordSequence" ("tenantId", module, prefix) VALUES (${tenantId}::uuid, ${module}, ${DEFAULT_RECORD_PREFIX[module]!})
      ON CONFLICT ("tenantId", module) DO NOTHING`;
    const rows = await tx.$queryRaw<SequenceRow[]>`
      SELECT module, prefix, padding, "nextSeq" FROM "RecordSequence" WHERE "tenantId" = ${tenantId}::uuid AND module = ${module} FOR UPDATE`;
    return rows[0]!;
  }
}

const ModuleParam = z.string().transform((m) => m.toUpperCase()).pipe(z.enum(MODULES));

@Controller('admin/record-ids')
@RequireSystemPermission('settings.manage')
export class RecordIdsController {
  constructor(private readonly ids: RecordIdsService) {}

  @Get()
  list() {
    return this.ids.list();
  }

  @Put(':module')
  save(@Param('module', new ZodPipe(ModuleParam)) module: ModuleName, @Body(new ZodPipe(SaveBody)) body: SaveBody) {
    return this.ids.save(module, body);
  }
}
