import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CustomFieldType } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../access/access.service';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequireSystemPermission } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { ZodPipe } from '../validation/zod';
import { CustomFieldsService, OPTIONS_BY_TYPE } from './custom-fields.service';

const ModuleParam = z.enum(MODULES);

const CreateField = z.object({
  module: ModuleParam,
  apiName: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use 2–40 lowercase letters, digits or _, starting with a letter'),
  label: z.string().trim().min(1).max(100),
  type: z.nativeEnum(CustomFieldType),
  required: z.boolean().default(false),
  unique: z.boolean().default(false),
  options: z.record(z.unknown()).default({}),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
}).strict();

/** Type, api name and module never change: stored values and integrations depend on them. */
const UpdateField = z.object({
  label: z.string().trim().min(1).max(100).optional(),
  required: z.boolean().optional(),
  options: z.record(z.unknown()).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
}).strict();

@Injectable()
export class CustomFieldsAdminService {
  constructor(private readonly db: DatabaseService, private readonly fields: CustomFieldsService) {}

  list(module?: ModuleName, includeArchived = false) {
    return this.db.tx((tx) =>
      tx.customFieldDefinition.findMany({
        where: { ...(module ? { module } : {}), ...(includeArchived ? {} : { archivedAt: null }) },
        orderBy: [{ module: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
    );
  }

  async create(input: z.infer<typeof CreateField>) {
    const mod = CustomFieldsService.moduleOrThrow(input.module);
    if (mod.standardFields.includes(input.apiName)) {
      throw AppError.unprocessable('RESERVED_NAME', `${input.apiName} is a standard field of ${input.module}`);
    }
    const options = this.parseOptions(input.type, input.options);
    if (input.type === 'FORMULA') {
      if (input.required || input.unique) throw AppError.unprocessable('INVALID_FIELD', 'Formula fields cannot be required or unique');
      await this.fields.checkFormula(input.module, options.expression as string);
    }
    if (input.unique && !['TEXT', 'EMAIL', 'PHONE', 'NUMBER', 'URL'].includes(input.type)) {
      throw AppError.unprocessable('INVALID_FIELD', 'Only text, email, phone, URL and number fields can be unique');
    }
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      const clash = await tx.customFieldDefinition.findUnique({
        where: { tenantId_module_apiName: { tenantId, module: input.module, apiName: input.apiName } },
      });
      if (clash) {
        throw AppError.conflict('DUPLICATE', clash.archivedAt
          ? `${input.apiName} belonged to an archived field; choose another name so old values are not mixed up`
          : `${input.module} already has a field ${input.apiName}`);
      }
      return tx.customFieldDefinition.create({ data: { ...input, options: options as object, tenantId } });
    });
  }

  async update(id: string, input: z.infer<typeof UpdateField>) {
    return this.db.tx(async (tx) => {
      const def = await tx.customFieldDefinition.findUnique({ where: { id } });
      if (!def || def.archivedAt) throw AppError.notFound();
      let options: Record<string, unknown> | undefined;
      if (input.options) {
        options = this.parseOptions(def.type, input.options);
        if (def.type === 'FORMULA') await this.fields.checkFormula(def.module as ModuleName, options.expression as string, tx);
      }
      if (input.required && def.type === 'FORMULA') throw AppError.unprocessable('INVALID_FIELD', 'Formula fields cannot be required');
      return tx.customFieldDefinition.update({ where: { id }, data: { ...input, ...(options ? { options: options as object } : {}) } });
    });
  }

  /** Archive: the field disappears from forms and responses; stored values are kept. Formulas that use it must go first. */
  async archive(id: string) {
    await this.db.tx(async (tx) => {
      const def = await tx.customFieldDefinition.findUnique({ where: { id } });
      if (!def || def.archivedAt) throw AppError.notFound();
      const formulas = await tx.customFieldDefinition.findMany({ where: { module: def.module, type: 'FORMULA', archivedAt: null } });
      const users = formulas.filter((f) => new RegExp(`\\b${def.apiName}\\b`).test(String((f.options as { expression?: string }).expression)));
      if (users.length) {
        throw AppError.conflict('FIELD_IN_USE', `Used by formula field(s): ${users.map((u) => u.apiName).join(', ')}`);
      }
      await tx.customFieldDefinition.update({ where: { id }, data: { archivedAt: new Date() } });
    });
  }

  private parseOptions(type: CustomFieldType, options: Record<string, unknown>): Record<string, unknown> {
    const r = OPTIONS_BY_TYPE[type].safeParse(options);
    if (!r.success) {
      throw AppError.unprocessable('INVALID_OPTIONS', r.error.issues.map((i) => `${i.path.join('.') || 'options'}: ${i.message}`).join('; '));
    }
    return r.data as Record<string, unknown>;
  }
}

@Controller('admin/custom-fields')
@RequireSystemPermission('settings.manage')
export class CustomFieldsAdminController {
  constructor(private readonly admin: CustomFieldsAdminService) {}

  @Get()
  list(@Query('module') module?: string, @Query('includeArchived') includeArchived?: string) {
    return this.admin.list(module ? ModuleParam.parse(module) : undefined, includeArchived === 'true');
  }

  @Post()
  create(@Body(new ZodPipe(CreateField)) body: z.infer<typeof CreateField>) {
    return this.admin.create(body);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateField)) body: z.infer<typeof UpdateField>) {
    return this.admin.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  archive(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.archive(id);
  }
}

/** Definitions for forms and list columns; any user who can view the module. Hidden fields are left out. */
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(private readonly fields: CustomFieldsService, private readonly access: AccessService) {}

  @Get()
  async list(@Query('module') module: string) {
    const m = ModuleParam.parse(module);
    await this.access.assertCan(m, 'view');
    const [defs, fa] = await Promise.all([this.fields.definitions(m), this.access.fieldAccess(m)]);
    return defs
      .filter((d) => fa.get(`customFields.${d.apiName}`) !== 'HIDDEN')
      .map((d) => ({
        id: d.id, apiName: d.apiName, label: d.label, type: d.type, required: d.required, unique: d.unique,
        options: d.options, sortOrder: d.sortOrder,
        readOnly: d.type === 'FORMULA' || fa.get(`customFields.${d.apiName}`) === 'READ',
      }));
  }
}
