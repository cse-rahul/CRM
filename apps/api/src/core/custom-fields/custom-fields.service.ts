import { Injectable } from '@nestjs/common';
import { Prisma, type CustomFieldDefinition, type CustomFieldType } from '@prisma/client';
import { Decimal } from '@crm/money';
import { z } from 'zod';
import { AccessService, CF } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { RequestContext } from '../context/request-context';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { evaluate, FormulaError, parseFormula, referencedNames, type Node } from './formula';
import { LOOKUP_TARGETS, RECORD_MODULES, type RecordModule } from './registry';

// ───────────── Definition options, per type ─────────────

const TextOptions = z.object({ maxLength: z.number().int().min(1).max(255).optional() }).strict();
const DecimalOptions = z.object({ scale: z.number().int().min(0).max(6).optional() }).strict();
const PicklistOptions = z.object({
  values: z.array(z.string().trim().min(1).max(100)).min(1).max(500).refine((v) => new Set(v).size === v.length, 'Values must be unique'),
}).strict();
const LookupOptions = z.object({ targetModule: z.enum(Object.keys(LOOKUP_TARGETS) as [string, ...string[]]) }).strict();
const FormulaOptions = z.object({ expression: z.string().min(1).max(500), scale: z.number().int().min(0).max(6).optional() }).strict();
const NoOptions = z.object({}).strict();

export const OPTIONS_BY_TYPE: Record<CustomFieldType, z.ZodTypeAny> = {
  TEXT: TextOptions, TEXTAREA: NoOptions, NUMBER: NoOptions, DECIMAL: DecimalOptions, CURRENCY: NoOptions,
  DATE: NoOptions, DATETIME: NoOptions, BOOLEAN: NoOptions, PICKLIST: PicklistOptions, MULTI_PICKLIST: PicklistOptions,
  EMAIL: NoOptions, PHONE: NoOptions, URL: NoOptions, LOOKUP: LookupOptions, FORMULA: FormulaOptions,
};

const NUMERIC_TYPES: CustomFieldType[] = ['NUMBER', 'DECIMAL', 'CURRENCY'];
type Opts = { maxLength?: number; scale?: number; values?: string[]; targetModule?: string; expression?: string };
const opts = (d: CustomFieldDefinition) => (d.options ?? {}) as Opts;

export interface FieldError { field: string; message: string }

/** Stored custom field values: numbers as JSON numbers (so filters compare numerically), the rest as strings/booleans/arrays. */
export type StoredValues = Record<string, unknown>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9 ()-]{5,19}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Custom field metadata, write validation and read presentation (formulas, decimal formatting).
 * Values live in each record's customFields JSONB column.
 */
@Injectable()
export class CustomFieldsService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  static moduleOrThrow(module: string): RecordModule {
    const m = RECORD_MODULES[module as ModuleName];
    if (!m) throw AppError.unprocessable('MODULE_NOT_CUSTOMISABLE', `${module} does not support custom fields yet`);
    return m;
  }

  /** Active (not archived) definitions for a module, cached for the request. */
  definitions(module: ModuleName): Promise<CustomFieldDefinition[]> {
    return RequestContext.cached(`cfdefs:${module}`, () =>
      this.db.tx((tx) => tx.customFieldDefinition.findMany({ where: { module, archivedAt: null }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] })),
    );
  }

  /** Read the definitions afresh later in this request (after changing them). */
  forget(module: ModuleName): void {
    RequestContext.forget(`cfdefs:${module}`);
  }

  // ───────────── Writing ─────────────

  /**
   * Validate the customFields part of a create or update and return the full object to store.
   * `existing` is the record's current stored values (null on create). Keys set to null or '' are removed.
   */
  async prepareForWrite(
    module: ModuleName,
    input: Record<string, unknown> | undefined,
    existing: StoredValues | null,
    recordId?: string,
  ): Promise<StoredValues | undefined> {
    if (input === undefined && existing !== null) return undefined; // nothing to change
    const defs = await this.definitions(module);
    const byName = new Map(defs.map((d) => [d.apiName, d]));
    const errors: FieldError[] = [];
    const result: StoredValues = { ...(existing ?? {}) };

    for (const [key, raw] of Object.entries(input ?? {})) {
      const def = byName.get(key);
      if (!def) { errors.push({ field: key, message: 'Unknown or archived custom field' }); continue; }
      if (def.type === 'FORMULA') { errors.push({ field: key, message: 'Formula fields are calculated and cannot be set' }); continue; }
      if (raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) { delete result[key]; continue; }
      const v = await this.coerce(def, raw, existing?.[key]);
      if (typeof v === 'object' && v !== null && 'error' in v) errors.push({ field: key, message: String((v as { error: string }).error) });
      else result[key] = v;
    }

    for (const def of defs) {
      if (def.required && def.type !== 'FORMULA' && (result[def.apiName] === undefined || result[def.apiName] === null)) {
        errors.push({ field: def.apiName, message: `${def.label} is required` });
      }
    }

    if (!errors.length) errors.push(...(await this.uniqueViolations(module, defs, input ?? {}, result, recordId)));
    if (errors.length) {
      throw AppError.badRequest('CUSTOM_FIELD_INVALID', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
    }
    return result;
  }

  /** Whether a value would be accepted by this custom field on a new record (same rules as a write). */
  async accepts(def: CustomFieldDefinition, raw: unknown): Promise<boolean> {
    if (raw === null || raw === undefined || raw === '' || def.type === 'FORMULA') return false;
    const v = await this.coerce(def, raw);
    return !(typeof v === 'object' && v !== null && 'error' in v);
  }

  /** `previous`: the record's stored value; a picklist value since removed from the list stays valid on it. */
  private async coerce(def: CustomFieldDefinition, raw: unknown, previous?: unknown): Promise<unknown> {
    const o = opts(def);
    const fail = (error: string) => ({ error });
    switch (def.type) {
      case 'TEXT': {
        if (typeof raw !== 'string') return fail('Must be text');
        const max = o.maxLength ?? 255;
        return raw.length > max ? fail(`At most ${max} characters`) : raw;
      }
      case 'TEXTAREA':
        if (typeof raw !== 'string') return fail('Must be text');
        return raw.length > 32_000 ? fail('At most 32000 characters') : raw;
      case 'NUMBER': {
        const n = typeof raw === 'string' && /^-?\d+$/.test(raw) ? Number(raw) : raw;
        return typeof n === 'number' && Number.isSafeInteger(n) ? n : fail('Must be a whole number');
      }
      case 'DECIMAL':
      case 'CURRENCY': {
        const scale = def.type === 'CURRENCY' ? 2 : o.scale ?? 2;
        const text = typeof raw === 'number' && def.type === 'DECIMAL' ? String(raw) : raw;
        if (typeof text !== 'string' || !new RegExp(`^-?\\d{1,12}(\\.\\d{1,${Math.max(scale, 1)}})?$`).test(text) || (scale === 0 && text.includes('.'))) {
          return fail(def.type === 'CURRENCY' ? 'Use an amount string with up to 2 decimals, e.g. "1500.00"' : `Use a decimal with up to ${scale} decimals`);
        }
        return new Decimal(text).toNumber();
      }
      case 'DATE': {
        if (typeof raw !== 'string' || !ISO_DATE.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw) {
          return fail('Use a date as YYYY-MM-DD');
        }
        return raw;
      }
      case 'DATETIME': {
        if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(raw) || Number.isNaN(Date.parse(raw))) return fail('Use an ISO 8601 date-time');
        return new Date(raw).toISOString();
      }
      case 'BOOLEAN':
        return typeof raw === 'boolean' ? raw : fail('Must be true or false');
      case 'PICKLIST':
        return typeof raw === 'string' && (o.values!.includes(raw) || raw === previous) ? raw : fail(`Choose one of: ${o.values!.join(', ')}`);
      case 'MULTI_PICKLIST': {
        const kept = Array.isArray(previous) ? previous : [];
        if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !(o.values!.includes(x) || kept.includes(x)))) return fail(`Choose from: ${o.values!.join(', ')}`);
        return [...new Set(raw as string[])];
      }
      case 'EMAIL':
        return typeof raw === 'string' && raw.length <= 254 && EMAIL.test(raw) ? raw.toLowerCase() : fail('Must be an email address');
      case 'PHONE':
        return typeof raw === 'string' && PHONE.test(raw) ? raw : fail('Must be a phone number');
      case 'URL': {
        if (typeof raw !== 'string' || raw.length > 2000) return fail('Must be a web address');
        try {
          const u = new URL(raw);
          return u.protocol === 'http:' || u.protocol === 'https:' ? raw : fail('Must start with http:// or https://');
        } catch {
          return fail('Must be a web address');
        }
      }
      case 'LOOKUP': {
        if (typeof raw !== 'string' || !UUID.test(raw)) return fail('Must be a record id');
        const exists = await this.db.tx((tx) => LOOKUP_TARGETS[o.targetModule!]!(tx, raw));
        return exists ? raw : fail(`No ${o.targetModule!.toLowerCase()} with this id`);
      }
      case 'FORMULA':
        return fail('Formula fields are calculated and cannot be set');
    }
  }

  private async uniqueViolations(
    module: ModuleName, defs: CustomFieldDefinition[], input: Record<string, unknown>, result: StoredValues, recordId?: string,
  ): Promise<FieldError[]> {
    const mod = CustomFieldsService.moduleOrThrow(module);
    const errors: FieldError[] = [];
    for (const def of defs) {
      if (!def.unique || !(def.apiName in input) || result[def.apiName] === undefined) continue;
      const count = await this.db.tx((tx) =>
        mod.count(tx, {
          customFields: { path: [def.apiName], equals: result[def.apiName] as Prisma.InputJsonValue },
          ...(recordId ? { id: { not: recordId } } : {}),
          ...(mod.softDelete ? { deletedAt: null } : {}),
        }),
      );
      if (count) errors.push({ field: def.apiName, message: `Another record already has this ${def.label}` });
    }
    return errors;
  }

  // ───────────── Reading ─────────────

  /**
   * Shape stored values for a response: archived or unknown keys dropped, decimals as strings,
   * formulas calculated. A formula that uses a field the caller cannot see is left out too.
   */
  async present(module: ModuleName, record: Record<string, unknown>): Promise<Record<string, unknown>> {
    const defs = await this.definitions(module);
    const hidden = await this.access.hiddenFields(module);
    const stored = (record.customFields ?? {}) as StoredValues;
    const out: Record<string, unknown> = {};
    const numberOf = (name: string): Decimal | null => {
      const def = defs.find((d) => d.apiName === name);
      const v = def ? stored[name] : record[name];
      if (v === null || v === undefined) return null;
      try { return new Decimal(typeof v === 'number' ? String(v) : String(v)); } catch { return null; }
    };

    for (const def of defs) {
      if (def.type === 'FORMULA') {
        const tree = this.formulaTree(def);
        const refs = referencedNames(tree);
        if ([...refs].some((r) => hidden.has(r) || hidden.has(`${CF}${r}`))) continue;
        const value = evaluate(tree, numberOf);
        out[def.apiName] = value ? value.toFixed(opts(def).scale ?? 2) : null;
        continue;
      }
      const v = stored[def.apiName];
      if (v === undefined) continue;
      if (def.type === 'CURRENCY') out[def.apiName] = new Decimal(String(v)).toFixed(2);
      else if (def.type === 'DECIMAL') out[def.apiName] = new Decimal(String(v)).toFixed(opts(def).scale ?? 2);
      else out[def.apiName] = v;
    }
    return { ...record, customFields: out };
  }

  private formulaTree(def: CustomFieldDefinition): Node {
    const key = `formula:${def.id}:${def.createdAt.getTime()}`;
    const cache = RequestContext.get()?.cache;
    const cached = cache?.get(key) as Node | undefined;
    if (cached) return cached;
    const tree = parseFormula(opts(def).expression!);
    cache?.set(key, tree);
    return tree;
  }

  // ───────────── Definitions (admin) ─────────────

  /** Check a formula: it parses, and every name is a numeric custom field or standard numeric field of the module. */
  async checkFormula(module: ModuleName, expression: string, tx?: Tx): Promise<void> {
    let tree: Node;
    try {
      tree = parseFormula(expression);
    } catch (e) {
      throw AppError.unprocessable('INVALID_FORMULA', (e as FormulaError).message);
    }
    const mod = CustomFieldsService.moduleOrThrow(module);
    const defs = tx
      ? await tx.customFieldDefinition.findMany({ where: { module, archivedAt: null } })
      : await this.definitions(module);
    const numeric = new Set([...defs.filter((d) => NUMERIC_TYPES.includes(d.type)).map((d) => d.apiName), ...mod.numericFields]);
    const bad = [...referencedNames(tree)].filter((n) => !numeric.has(n));
    if (bad.length) {
      throw AppError.unprocessable('INVALID_FORMULA', `Formulas can use only number, decimal and currency fields. Not usable: ${bad.join(', ')}`);
    }
  }
}
