import {
  Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, type Type,
} from '@nestjs/common';
import { z } from 'zod';
import { AccessService } from '../access/access.service';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequirePermission } from '../access/decorators';
import { TimelineQuery } from '../audit/audit.controller';
import { ListQuery } from '../crud/list-query';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService } from '../database/database.service';
import { FieldRulesService } from '../rules/field-rules';
import { ButtonRulesService } from '../rules/button-rules';
import { FIXED_SECTIONS, LayoutsService } from '../layouts/layouts';
import { AppError } from '../errors/app-error';
import { ZodPipe } from '../validation/zod';
import { filterKind, inputSchema, isSortable } from './fields';
import { fieldErrorMap } from '../validation/error-map';
import { allModuleDefs, moduleDef, type ModuleDef } from './module-def';
import { RecordsService } from './records.service';

export function parseIfMatch(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const v = Number(header.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 1) throw AppError.badRequest('INVALID_IF_MATCH', 'If-Match must be the record version, e.g. "3"');
  return v;
}

/**
 * One REST controller per module, built from its definition:
 * GET /<path>, POST /<path>, GET|PATCH|DELETE /<path>/:id, GET /<path>/:id/timeline.
 */
export function recordController(def: ModuleDef): Type<unknown> {
  const m = def.module;
  const Create = inputSchema(def.fields, 'create', def.extraInput);
  const Update = inputSchema(def.fields, 'update', def.extraInput);
  const Errors = fieldErrorMap(def.fields);

  @Controller(def.path)
  class RecordController {
    constructor(readonly records: RecordsService) {}

    @Get()
    @RequirePermission(m, 'view')
    list(@Query(new ZodPipe(ListQuery)) q: ListQuery) {
      return this.records.list(m, q);
    }

    @Post()
    @RequirePermission(m, 'create')
    create(@Body(new ZodPipe(Create, Errors)) body: Record<string, unknown>) {
      return this.records.create(m, body);
    }

    @Get(':id')
    @RequirePermission(m, 'view')
    get(@Param('id', ParseUUIDPipe) id: string) {
      return this.records.get(m, id);
    }

    @Patch(':id')
    @RequirePermission(m, 'edit')
    update(
      @Param('id', ParseUUIDPipe) id: string,
      @Body(new ZodPipe(Update, Errors)) body: Record<string, unknown>,
      @Headers('if-match') ifMatch?: string,
    ) {
      return this.records.update(m, id, body, parseIfMatch(ifMatch));
    }

    @Delete(':id')
    @HttpCode(204)
    @RequirePermission(m, 'delete')
    remove(@Param('id', ParseUUIDPipe) id: string) {
      return this.records.remove(m, id);
    }

    @Get(':id/timeline')
    @RequirePermission(m, 'view')
    timeline(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(TimelineQuery)) q: z.infer<typeof TimelineQuery>) {
      return this.records.timeline(m, id, { ...q, actions: q.action });
    }
  }
  Object.defineProperty(RecordController, 'name', { value: `${def.plural.replace(/\s+/g, '')}Controller` });
  return RecordController;
}

/**
 * Metadata the web app builds lists, filters, forms and detail pages from. Only modules and fields the
 * caller may see are described; read-only access is reported per field.
 */
@Controller('meta')
export class MetaController {
  constructor(
    private readonly access: AccessService,
    private readonly customFields: CustomFieldsService,
    private readonly rules: FieldRulesService,
    private readonly db: DatabaseService,
    private readonly layouts: LayoutsService,
    private readonly buttonRules: ButtonRulesService,
  ) {}

  @Get('modules')
  async modules() {
    const out = [];
    for (const def of allModuleDefs()) {
      if (!(await this.access.can(def.module, 'view'))) continue;
      out.push({ module: def.module, path: def.path, label: def.label, plural: def.plural });
    }
    return out;
  }

  @Get('modules/:module')
  async module(@Param('module') module: string) {
    const m = z.enum(MODULES).parse(module.toUpperCase()) as ModuleName;
    const def = moduleDef(m);
    if (!def) throw AppError.notFound();
    await this.access.assertCan(m, 'view');
    const fa = await this.access.fieldAccess(m);
    const access = (name: string) => fa.get(name) ?? 'WRITE';
    // The organisation's layout: section order, where each field sits and in what order, names, unique fields.
    const layout = await this.layouts.effective(m);
    const place = new Map<string, { section: string; column: number; at: number }>();
    let at = 0;
    for (const s of layout.sections) s.columns.forEach((col, column) => { for (const k of col) place.set(k, { section: s.name, column, at: at++ }); });
    const position = (k: string) => place.get(k)?.at ?? Number.MAX_SAFE_INTEGER;
    // Fields taken off the layout keep working in lists and filters but have no section on forms and detail pages.
    const unused = new Set(layout.unused);
    const sectionOf = (k: string, fallback: string) => (unused.has(k) ? '' : place.get(k)?.section ?? fallback);
    const fields = [...def.fields]
      .sort((a, b) => position(a.name) - position(b.name))
      .filter((f) => access(f.name) !== 'HIDDEN')
      .map((f) => ({
        name: f.name, label: layout.labels[f.name] ?? f.label, type: f.type, section: sectionOf(f.name, f.section), column: place.get(f.name)?.column, position: place.get(f.name)?.at,
        unique: layout.unique.has(f.name),
        required: !!f.required || layout.required.has(f.name), readOnly: !!f.readOnly || access(f.name) === 'READ',
        options: layout.options[f.name] ?? f.options, maxLength: f.maxLength, max: f.max, hint: f.hint, defaultValue: f.defaultValue, visibleWhen: f.visibleWhen, group: f.group,
        lookup: f.lookup ? { module: f.lookup.module, path: moduleDef(f.lookup.module as ModuleName)?.path ?? null, relation: f.lookup.relation } : undefined,
        list: !!f.list, filterable: !!filterKind(f), sortable: isSortable(f),
      }));
    const customFields = [...(await this.customFields.definitions(m))]
      .sort((a, b) => position(`customFields.${a.apiName}`) - position(`customFields.${b.apiName}`))
      .filter((d) => access(`customFields.${d.apiName}`) !== 'HIDDEN')
      .map((d) => ({
        id: d.id, apiName: d.apiName, label: d.label, type: d.type, required: d.required, unique: d.unique,
        options: d.options, sortOrder: d.sortOrder, section: sectionOf(`customFields.${d.apiName}`, 'Additional information'),
        column: place.get(`customFields.${d.apiName}`)?.column, position: place.get(`customFields.${d.apiName}`)?.at,
        readOnly: d.type === 'FORMULA' || access(`customFields.${d.apiName}`) === 'READ',
      }));
    const can = Object.fromEntries(
      await Promise.all((['view', 'create', 'edit', 'delete', 'import', 'export'] as const).map(async (a) => [a, await this.access.can(m, a)])),
    );
    const related = [];
    for (const r of def.related ?? []) {
      const rd = moduleDef(r.module);
      if (rd && (await this.access.can(r.module, 'view'))) related.push({ ...r, path: rd.path, plural: rd.plural });
    }
    return {
      module: m, path: def.path, label: def.label, plural: def.plural,
      titleFields: def.titleFields, sections: [...layout.sections.map((s) => s.name), ...def.sections.filter((s) => FIXED_SECTIONS.has(s))], defaultSort: def.defaultSort ?? '-createdAt',
      fields, customFields, related, features: def.features ?? {}, can, buttons: await this.buttonRules.forMe(def),
      fieldRules: (await this.db.tx((tx) => this.rules.active(tx, m))).map((r) => ({
        id: r.id, name: r.name, conditionField: r.conditionField, operator: r.operator, values: r.values,
        requiredFields: r.requiredFields, showFields: r.showFields, hideFields: r.hideFields, askInPopup: r.askInPopup,
      })),
    };
  }
}
