import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { MODULES, type ModuleName } from '../access/catalog';
import { AccessService } from '../access/access.service';
import { RequestContext } from '../context/request-context';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { moduleDef, type ModuleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';

const CF = 'customFields.';
/** Field types a list cell cannot show in one line. */
const NOT_LISTABLE = new Set(['textarea', 'address']);
export const MAX_LIST_COLUMNS = 30;

export type ListColumnsSource = 'user' | 'org' | 'system';
export interface ListColumns {
  /** The columns in force for the caller, in order. */
  columns: string[];
  /** Where they come from: the caller's own choice, the organisation's default, or the module's built-in default. */
  source: ListColumnsSource;
  /** The default for everyone who has not chosen their own: the organisation's, else the built-in one. */
  defaultColumns: string[];
  /** Whether the organisation has set its own default. */
  hasOrgDefault: boolean;
  /** Whether the caller may change the organisation's default. */
  canManageDefault: boolean;
}

/**
 * List page columns and their order. Each user may choose their own per module; an admin (settings.manage) sets
 * the organisation's default for everyone else; with neither, the module's built-in list fields apply. Fields the
 * caller's profile hides are left out by the web app, which only knows the fields /meta describes.
 */
@Injectable()
export class ListColumnsService {
  constructor(private readonly db: DatabaseService, private readonly customFields: CustomFieldsService, private readonly access: AccessService) {}

  private def(module: ModuleName): ModuleDef {
    const def = moduleDef(module);
    if (!def) throw AppError.notFound('Unknown module');
    return def;
  }

  /** Every key a list can show: one-line standard fields and custom fields. */
  private async choices(def: ModuleDef): Promise<Set<string>> {
    const defs = await this.customFields.definitions(def.module as ModuleName);
    return new Set([
      ...def.fields.filter((f) => !NOT_LISTABLE.has(f.type)).map((f) => f.name),
      ...defs.map((d) => CF + d.apiName),
    ]);
  }

  async get(module: ModuleName): Promise<ListColumns> {
    const def = this.def(module);
    await this.access.assertCan(module, 'view');
    const p = RequestContext.principal();
    const [known, [org, mine]] = await Promise.all([
      this.choices(def),
      this.db.tx((tx) => Promise.all([
        tx.listColumnsDefault.findUnique({ where: { tenantId_module: { tenantId: p.tenantId, module } } }),
        tx.userListColumns.findUnique({ where: { userId_module: { userId: p.userId, module } } }),
      ])),
    ]);
    // A field deleted since it was chosen simply drops out.
    const valid = (keys: string[] | undefined) => (keys ?? []).filter((k) => known.has(k));
    const system = def.fields.filter((f) => f.list).map((f) => f.name);
    const orgCols = valid(org?.columns);
    const defaultColumns = orgCols.length ? orgCols : system;
    const own = valid(mine?.columns);
    return {
      columns: own.length ? own : defaultColumns,
      source: own.length ? 'user' : orgCols.length ? 'org' : 'system',
      defaultColumns,
      hasOrgDefault: orgCols.length > 0,
      canManageDefault: this.access.hasSystem('settings.manage'),
    };
  }

  async save(module: ModuleName, body: ListColumnsBody): Promise<ListColumns> {
    const def = this.def(module);
    await this.access.assertCan(module, 'view');
    this.assertScope(body.scope);
    const known = await this.choices(def);
    body.columns.forEach((k, i) => {
      if (!known.has(k)) throw AppError.badRequest('VALIDATION_FAILED', `Unknown column ${k}`, [{ path: `columns.${i}`, message: 'Unknown column' }]);
    });
    const p = RequestContext.principal();
    const columns = body.columns;
    await this.db.tx(async (tx) => {
      if (body.scope === 'org') {
        await tx.listColumnsDefault.upsert({
        where: { tenantId_module: { tenantId: p.tenantId, module } },
        create: { tenantId: p.tenantId, module, columns, updatedBy: p.userId },
        update: { columns, updatedBy: p.userId },
        });
      } else {
        await tx.userListColumns.upsert({
          where: { userId_module: { userId: p.userId, module } },
          create: { tenantId: p.tenantId, userId: p.userId, module, columns },
          update: { columns },
        });
      }
    });
    return this.get(module);
  }

  /** Back to the default: the caller's own choice goes, or the organisation's default goes (built-in again). */
  async reset(module: ModuleName, scope: Scope): Promise<ListColumns> {
    this.def(module);
    await this.access.assertCan(module, 'view');
    this.assertScope(scope);
    const p = RequestContext.principal();
    await this.db.tx(async (tx) => {
      if (scope === 'org') await tx.listColumnsDefault.deleteMany({ where: { module } });
      else await tx.userListColumns.deleteMany({ where: { userId: p.userId, module } });
    });
    return this.get(module);
  }

  private assertScope(scope: Scope) {
    if (scope === 'org' && !this.access.hasSystem('settings.manage')) {
      throw AppError.forbidden('FORBIDDEN', 'Only those who manage settings can change the default columns for everyone');
    }
  }
}

const Scope = z.enum(['me', 'org']);
type Scope = z.infer<typeof Scope>;
export const ListColumnsBody = z.object({
  columns: z.array(z.string().min(1).max(100)).min(1, 'Keep at least one column').max(MAX_LIST_COLUMNS, `At most ${MAX_LIST_COLUMNS} columns`)
    .refine((c) => new Set(c).size === c.length, 'A column is listed twice'),
  scope: Scope.default('me'),
}).strict();
export type ListColumnsBody = z.infer<typeof ListColumnsBody>;

const ModuleParam = z.string().transform((m) => m.toUpperCase()).pipe(z.enum(MODULES));

@Controller('meta/modules/:module/list-columns')
export class ListColumnsController {
  constructor(private readonly columns: ListColumnsService) {}

  @Get()
  get(@Param('module') module: string) { return this.columns.get(ModuleParam.parse(module) as ModuleName); }

  @Put()
  save(@Param('module') module: string, @Body(new ZodPipe(ListColumnsBody)) body: ListColumnsBody) {
    return this.columns.save(ModuleParam.parse(module) as ModuleName, body);
  }

  @Delete()
  @HttpCode(200)
  reset(@Param('module') module: string, @Query('scope') scope?: string) {
    return this.columns.reset(ModuleParam.parse(module) as ModuleName, Scope.parse(scope ?? 'me'));
  }
}
