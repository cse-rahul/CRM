import type { CustomFieldDefinition, CustomFieldType } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../errors/app-error';

/**
 * Ad-hoc list filters, sent as ?filter=<JSON array>, combined with AND:
 *   [{"field":"industry","op":"eq","value":"IT"}, {"field":"customFields.region","op":"in","value":["North","West"]}]
 */
export const FilterCondition = z.object({
  field: z.string().min(1).max(80),
  op: z.enum(['eq', 'ne', 'contains', 'startsWith', 'in', 'gt', 'gte', 'lt', 'lte', 'isEmpty', 'isNotEmpty', 'includes']),
  value: z.unknown().optional(),
});
export type FilterCondition = z.infer<typeof FilterCondition>;

export const FilterParam = z
  .string()
  .max(5000)
  .transform((s, ctx) => {
    try {
      return z.array(FilterCondition).max(20).parse(JSON.parse(s));
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'filter must be a JSON array of {field, op, value}' });
      return z.NEVER;
    }
  });

export type FieldKind = 'string' | 'number' | 'date' | 'uuid' | 'boolean' | 'multi';

const OPS: Record<FieldKind, FilterCondition['op'][]> = {
  string: ['eq', 'ne', 'contains', 'startsWith', 'in', 'isEmpty', 'isNotEmpty'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'isEmpty', 'isNotEmpty'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'isEmpty', 'isNotEmpty'],
  uuid: ['eq', 'ne', 'in', 'isEmpty', 'isNotEmpty'],
  boolean: ['eq'],
  multi: ['includes'],
};

const CUSTOM_KIND: Partial<Record<CustomFieldType, FieldKind>> = {
  TEXT: 'string', TEXTAREA: 'string', EMAIL: 'string', PHONE: 'string', URL: 'string', PICKLIST: 'string',
  NUMBER: 'number', DECIMAL: 'number', CURRENCY: 'number',
  DATE: 'date', DATETIME: 'date', BOOLEAN: 'boolean', LOOKUP: 'uuid', MULTI_PICKLIST: 'multi',
};

/** Ops that cannot be expressed on a JSONB path without raw SQL. */
const CUSTOM_UNSUPPORTED: FilterCondition['op'][] = ['isEmpty', 'isNotEmpty', 'ne'];

type Where = Record<string, unknown>;

function bad(message: string): never {
  throw AppError.badRequest('INVALID_FILTER', message);
}

function scalar(kind: FieldKind, value: unknown, field: string): unknown {
  if (kind === 'number') {
    const n = typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) bad(`${field}: value must be a number`);
    return n;
  }
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') bad(`${field}: value must be true or false`);
    return value;
  }
  if (typeof value !== 'string' || value.length > 500) bad(`${field}: value must be text`);
  return value;
}

/**
 * Turn conditions into a Prisma where. `standard` lists the module's filterable fields and their kinds;
 * `hidden` holds fields the caller cannot see (filtering on them would reveal their values).
 */
export function buildFilter(
  conditions: FilterCondition[],
  standard: Record<string, FieldKind>,
  customDefs: CustomFieldDefinition[],
  hidden: Set<string>,
): Where[] {
  return conditions.map((c) => {
    if (hidden.has(c.field)) throw AppError.badRequest('FIELD_NOT_FILTERABLE', `You cannot filter on ${c.field}`);

    if (c.field.startsWith('customFields.')) {
      const name = c.field.slice('customFields.'.length);
      const def = customDefs.find((d) => d.apiName === name);
      const kind = def && CUSTOM_KIND[def.type];
      if (!def || !kind) bad(`${c.field} is not a filterable field`);
      if (!OPS[kind].includes(c.op) || CUSTOM_UNSUPPORTED.includes(c.op)) bad(`${c.op} is not available for ${c.field}`);
      const path = [name];
      switch (c.op) {
        case 'eq': return { customFields: { path, equals: scalar(kind, c.value, c.field) } };
        case 'contains': return { customFields: { path, string_contains: scalar(kind, c.value, c.field) } };
        case 'startsWith': return { customFields: { path, string_starts_with: scalar(kind, c.value, c.field) } };
        case 'includes': return { customFields: { path, array_contains: [scalar('string', c.value, c.field)] } };
        case 'in': {
          if (!Array.isArray(c.value) || !c.value.length || c.value.length > 100) bad(`${c.field}: in needs a list of values`);
          return { OR: c.value.map((v) => ({ customFields: { path, equals: scalar(kind, v, c.field) } })) };
        }
        default: return { customFields: { path, [c.op]: scalar(kind, c.value, c.field) } };
      }
    }

    const kind = standard[c.field];
    if (!kind) bad(`${c.field} is not a filterable field`);
    if (!OPS[kind].includes(c.op)) bad(`${c.op} is not available for ${c.field}`);
    const val = () => {
      if (kind === 'date') {
        if (typeof c.value !== 'string' || Number.isNaN(Date.parse(c.value))) bad(`${c.field}: value must be a date`);
        return new Date(c.value);
      }
      if (kind === 'number') return String(scalar('number', c.value, c.field));
      return scalar(kind === 'uuid' ? 'string' : kind, c.value, c.field);
    };
    switch (c.op) {
      case 'eq': return { [c.field]: kind === 'string' ? { equals: val(), mode: 'insensitive' } : val() };
      case 'ne': return { NOT: { [c.field]: val() } };
      case 'contains': return { [c.field]: { contains: val(), mode: 'insensitive' } };
      case 'startsWith': return { [c.field]: { startsWith: val(), mode: 'insensitive' } };
      case 'in': {
        if (!Array.isArray(c.value) || !c.value.length || c.value.length > 100) bad(`${c.field}: in needs a list of values`);
        return { [c.field]: { in: c.value.map((v) => scalar('string', v, c.field)) } };
      }
      case 'isEmpty': return { [c.field]: null };
      case 'isNotEmpty': return { NOT: { [c.field]: null } };
      default: return { [c.field]: { [c.op]: val() } };
    }
  });
}
