import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { FieldRule } from '@prisma/client';
import { z } from 'zod';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequireSystemPermission } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { moduleDef, type WriteContext } from '../records/module-def';
import { ZodPipe } from '../validation/zod';

export const RULE_OPERATORS = ['IN', 'NOT_IN', 'EMPTY', 'NOT_EMPTY'] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];
export type RuleShape = Pick<FieldRule, 'conditionField' | 'operator' | 'values'>;

export const isEmptyValue = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

const asText = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/** Whether a record's value for the watched field meets the rule. Multi-picklists match when any value matches. */
export function ruleMatches(rule: RuleShape, value: unknown): boolean {
  if (rule.operator === 'EMPTY') return isEmptyValue(value);
  if (rule.operator === 'NOT_EMPTY') return !isEmptyValue(value);
  const have = Array.isArray(value) ? value.map(asText) : isEmptyValue(value) ? [] : [asText(value)];
  const hit = have.some((v) => rule.values.includes(v));
  return rule.operator === 'IN' ? hit : !hit;
}

/** A record's value by rule field name: a standard field or customFields.<apiName>. */
export function valueOf(get: (field: string) => unknown, field: string): unknown {
  if (!field.startsWith('customFields.')) return get(field);
  const cf = (get('customFields') ?? {}) as Record<string, unknown>;
  return cf[field.slice('customFields.'.length)];
}

const FieldName = z.string().regex(/^(customFields\.)?[A-Za-z_][A-Za-z0-9_]*$/, 'Unknown field');
const RuleBody = z.object({
  module: z.enum(MODULES),
  name: z.string().trim().min(1, 'Name the rule').max(100),
  isActive: z.boolean().default(true),
  conditionField: FieldName,
  operator: z.enum(RULE_OPERATORS).default('IN'),
  values: z.array(z.string().max(200)).max(50).default([]),
  requiredFields: z.array(FieldName).max(30).default([]),
  showFields: z.array(FieldName).max(30).default([]),
  hideFields: z.array(FieldName).max(30).default([]),
  askInPopup: z.boolean().default(true),
}).strict();
type RuleBody = z.infer<typeof RuleBody>;
const RulePatch = RuleBody.partial().omit({ module: true }).strict();
type RulePatch = z.infer<typeof RulePatch>;

const fail = (path: string, message: string) => AppError.badRequest('VALIDATION_FAILED', message, [{ path, message }]);

/**
 * Field rules (layout rules): when a field matches, other fields become mandatory, shown or hidden. Forms apply
 * them as the user types; the server enforces the mandatory part on every save, from any client.
 */
@Injectable()
export class FieldRulesService {
  constructor(private readonly db: DatabaseService, private readonly customFields: CustomFieldsService) {}

  active(tx: Tx, module: string) {
    return tx.fieldRule.findMany({ where: { module, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  }

  /** Mandatory fields of every matching rule must be filled in, or the save is refused with the fields to ask for. */
  async enforce(module: ModuleName, ctx: WriteContext): Promise<void> {
    const rules = await this.active(ctx.tx, module);
    if (!rules.length) return;
    const get = (k: string) => {
      if (k === 'customFields') return { ...((ctx.existing?.customFields ?? {}) as object), ...((ctx.data.customFields ?? {}) as object) };
      return k in ctx.data ? ctx.data[k] : ctx.existing?.[k];
    };
    const missing = new Set<string>();
    const names: string[] = [];
    for (const r of rules) {
      if (!ruleMatches(r, valueOf(get, r.conditionField))) continue;
      const empty = r.requiredFields.filter((f) => isEmptyValue(valueOf(get, f)));
      if (empty.length) { empty.forEach((f) => missing.add(f)); names.push(r.name); }
    }
    if (!missing.size) return;
    const labels = await this.labels(module);
    const fields = [...missing];
    throw AppError.unprocessable('FIELD_RULE', `Fill in ${fields.map((f) => labels.get(f) ?? f).join(', ')} (${names.join(', ')})`, {
      fields, rules: names, details: fields.map((f) => ({ path: f, message: `${labels.get(f) ?? f} is required` })),
    });
  }

  private async labels(module: ModuleName) {
    const m = new Map<string, string>((moduleDef(module)?.fields ?? []).map((f) => [f.name, f.label]));
    for (const d of await this.customFields.definitions(module)) m.set(`customFields.${d.apiName}`, d.label);
    return m;
  }

  list(module?: string) {
    return this.db.tx((tx) => tx.fieldRule.findMany({ where: module ? { module } : {}, orderBy: [{ module: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] }));
  }

  /** Every field named in a rule must exist on the module and be one a form can fill in. */
  private async check(module: ModuleName, r: Omit<RuleBody, 'module'>) {
    const def = moduleDef(module);
    if (!def) throw fail('module', 'This module has no fields');
    const standard = new Map(def.fields.map((f) => [f.name, f]));
    const custom = new Map((await this.customFields.definitions(module)).map((d) => [`customFields.${d.apiName}`, d]));
    const known = (f: string) => standard.has(f) || custom.has(f);
    const writable = (f: string) => (standard.has(f) ? !standard.get(f)!.readOnly : custom.has(f) && custom.get(f)!.type !== 'FORMULA');
    if (!known(r.conditionField)) throw fail('conditionField', 'Choose a field of this module');
    if ((r.operator === 'IN' || r.operator === 'NOT_IN') && !r.values.length) throw fail('values', 'Choose at least one value');
    for (const key of ['requiredFields', 'showFields', 'hideFields'] as const) {
      for (const f of r[key]) {
        if (!known(f)) throw fail(key, `Unknown field ${f}`);
        if (key === 'requiredFields' && !writable(f)) throw fail(key, `${f} is filled in by the system and cannot be mandatory`);
        if (f === r.conditionField) throw fail(key, 'A rule cannot act on the field it watches');
      }
    }
    if (!r.requiredFields.length && !r.showFields.length && !r.hideFields.length) throw fail('requiredFields', 'Choose fields to make mandatory, show or hide');
    if (r.hideFields.some((f) => r.requiredFields.includes(f))) throw fail('hideFields', 'A mandatory field cannot be hidden');
  }

  async create(body: RuleBody) {
    await this.check(body.module as ModuleName, body);
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      const sortOrder = await tx.fieldRule.count({ where: { module: body.module } });
      return tx.fieldRule.create({ data: { ...body, tenantId, sortOrder } });
    });
  }

  async update(id: string, patch: RulePatch) {
    return this.db.tx(async (tx) => {
      const current = await tx.fieldRule.findUnique({ where: { id } });
      if (!current) throw AppError.notFound('Rule not found');
      const next = { ...current, ...patch, operator: (patch.operator ?? current.operator) as RuleOperator };
      await this.check(current.module as ModuleName, next);
      return tx.fieldRule.update({ where: { id }, data: patch });
    });
  }

  async remove(id: string) {
    await this.db.tx(async (tx) => {
      if (!(await tx.fieldRule.deleteMany({ where: { id } })).count) throw AppError.notFound('Rule not found');
    });
  }
}

@Controller('admin/field-rules')
export class FieldRulesController {
  constructor(private readonly rules: FieldRulesService) {}

  @Get()
  @RequireSystemPermission('settings.manage')
  list(@Query('module') module?: string) { return this.rules.list(module?.toUpperCase()); }

  @Post()
  @RequireSystemPermission('settings.manage')
  create(@Body(new ZodPipe(RuleBody)) body: RuleBody) { return this.rules.create(body); }

  @Patch(':id')
  @RequireSystemPermission('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RulePatch)) body: RulePatch) { return this.rules.update(id, body); }

  @Delete(':id')
  @HttpCode(204)
  @RequireSystemPermission('settings.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) { await this.rules.remove(id); }
}
