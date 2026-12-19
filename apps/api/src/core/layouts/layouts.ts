import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Put } from '@nestjs/common';
import { Prisma, type CustomFieldDefinition } from '@prisma/client';
import { z } from 'zod';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequireSystemPermission } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import type { FieldDef, FieldType } from '../records/fields';
import { moduleDef, type ModuleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';

/** Sections the app draws itself (record history, document totals): never rearranged. */
export const FIXED_SECTIONS = new Set(['System', 'Totals']);
/** Where custom fields sit until an admin places them. */
export const CUSTOM_SECTION = 'Additional information';
/** Standard field types that can be kept unique (no two records with the same value, ignoring case). */
export const UNIQUE_STANDARD_TYPES: FieldType[] = ['text', 'email', 'phone', 'url', 'gstin', 'pan', 'integer'];
/** Custom field types that can be unique (as when creating a custom field). */
export const UNIQUE_CUSTOM_TYPES = ['TEXT', 'EMAIL', 'PHONE', 'NUMBER', 'URL'];

const CF = 'customFields.';

export interface EffectiveLayout {
  /** Sections in order, each with its field keys (standard names or customFields.<apiName>). */
  sections: { name: string; fields: string[] }[];
  /** Fields taken off the layout (Unused items). */
  unused: string[];
  /** Renamed standard fields. */
  labels: Record<string, string>;
  /** Standard fields that must be unique. */
  unique: Set<string>;
  /** Standard fields the organisation made mandatory. */
  required: Set<string>;
}

interface Stored { sections: { name: string; fields: string[] }[]; labels: Record<string, string>; unique: string[]; required: string[]; unused: string[] }

const tableOf = (def: ModuleDef) => def.delegate.charAt(0).toUpperCase() + def.delegate.slice(1);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

/** Standard fields the layout arranges: outside the app's own sections. */
const editableFields = (def: ModuleDef): FieldDef[] => def.fields.filter((f) => !FIXED_SECTIONS.has(f.section));
const DOCUMENT_SYSTEM = ['status', 'contactId', 'dealId', 'customerGstin', 'billingStateCode', 'shippingStateCode', 'billingAddress', 'shippingAddress', 'subscriptionStart', 'subscriptionEnd'];
/**
 * Standard fields the app's own logic reads, beyond each module's mandatory, computed and lookup fields: lead
 * conversion, GST (GSTIN, state, addresses), pipelines and forecasts, pricing, stock and serials, document status.
 * Like the standard fields of mainstream CRMs, they can be renamed, moved and (when people fill them) made
 * mandatory, but never taken off the layout.
 */
export const SYSTEM_FIELDS: Partial<Record<ModuleName, readonly string[]>> = {
  LEAD: ['firstName', 'company', 'email', 'phone', 'leadStatus', 'leadSource'],
  ACCOUNT: ['customerKind', 'gstin', 'billingStateCode', 'billingAddress', 'shippingAddress'],
  CONTACT: ['firstName', 'email', 'phone'],
  DEAL: ['amount', 'closingDate', 'probability', 'dealType'],
  PRODUCT: ['code', 'isActive', 'unitPrice', 'billingFrequency', 'termMonths', 'unit', 'hsnSac', 'taxRate', 'purchasePrice', 'trackInventory', 'trackSerial'],
  QUOTE: [...DOCUMENT_SYSTEM, 'validUntil'],
  SALES_ORDER: [...DOCUMENT_SYSTEM],
  INVOICE: [...DOCUMENT_SYSTEM, 'dueDate'],
  VENDOR: ['gstin', 'billingStateCode', 'billingAddress', 'isActive'],
  PURCHASE_ORDER: ['status', 'vendorGstin', 'vendorStateCode'],
  ASSET: ['status', 'warrantyEnd'],
};
/** A field the system relies on: mandatory, computed, the record's title, its owner or territory, a link to another record, or listed above. */
export const systemField = (def: ModuleDef, f: FieldDef) =>
  !!f.required || !!f.readOnly || f.type === 'lookup' || def.titleFields.includes(f.name) || f.name === 'ownerId' || f.name === 'territoryId'
  || !!SYSTEM_FIELDS[def.module]?.includes(f.name);
/** A standard field can come off the layout unless the system relies on it. */
export const removableStandard = (def: ModuleDef, f: FieldDef) => !systemField(def, f);
/** A standard field the organisation can make mandatory: one people fill in. */
const canRequireStandard = (f: FieldDef) => !f.required && !f.readOnly && f.type !== 'boolean';
const canBeUniqueStandard = (f: FieldDef) => UNIQUE_STANDARD_TYPES.includes(f.type) && !f.readOnly;

/**
 * Module layouts (Settings → Layouts): the organisation decides the order of sections, which fields sit in each
 * and in what order, which come off the layout, renames fields, and makes fields mandatory or unique. Forms,
 * detail pages, lists and filters read the result through /meta. Custom fields keep their label, mandatory
 * and unique flags on their own definition.
 */
@Injectable()
export class LayoutsService {
  constructor(private readonly db: DatabaseService, private readonly customFields: CustomFieldsService) {}

  private def(module: ModuleName): ModuleDef {
    const def = moduleDef(module);
    if (!def) throw AppError.notFound('Unknown module');
    return def;
  }

  /** The layout in force, for the current organisation. Cached for the request unless `fresh`. */
  async effective(module: ModuleName, fresh = false): Promise<EffectiveLayout> {
    const load = () => this.compute(module);
    return fresh ? load() : RequestContext.cached(`layout:${module}`, load);
  }

  private async compute(module: ModuleName): Promise<EffectiveLayout> {
    const def = this.def(module);
    const [row, defs] = await Promise.all([
      this.db.tx((tx) => tx.moduleLayout.findUnique({ where: { tenantId_module: { tenantId: RequestContext.principal().tenantId, module } } })),
      this.customFields.definitions(module),
    ]);
    return arrange(def, defs, row ? {
      sections: row.sections as unknown as Stored['sections'], labels: row.labels as Record<string, string>,
      unique: row.uniqueFields, required: row.requiredFields, unused: row.unusedFields,
    } : null);
  }

  // ───────────── Admin ─────────────

  /** Everything the layout editor shows: sections with their fields, unused fields, names and flags. */
  async editor(module: ModuleName) {
    const def = this.def(module);
    const layout = await this.effective(module, true);
    const defs = await this.customFields.definitions(module);
    const byKey = new Map<string, Record<string, unknown>>();
    for (const f of editableFields(def)) {
      byKey.set(f.name, {
        key: f.name, label: layout.labels[f.name] ?? f.label, defaultLabel: f.label, type: f.type, custom: false,
        required: !!f.required || layout.required.has(f.name), requiredLocked: !!f.required, canRequire: canRequireStandard(f),
        unique: layout.unique.has(f.name), canBeUnique: canBeUniqueStandard(f), removable: removableStandard(def, f), system: systemField(def, f),
      });
    }
    for (const d of defs) {
      byKey.set(CF + d.apiName, {
        key: CF + d.apiName, label: d.label, defaultLabel: d.label, type: d.type, custom: true,
        required: d.required, requiredLocked: false, canRequire: d.type !== 'FORMULA',
        unique: d.unique, canBeUnique: UNIQUE_CUSTOM_TYPES.includes(d.type), removable: true, system: false,
        id: d.id, apiName: d.apiName,
      });
    }
    const fields = (keys: string[]) => keys.map((k) => byKey.get(k)!).filter(Boolean);
    return {
      module, label: def.label, plural: def.plural,
      sections: layout.sections.map((s) => ({ name: s.name, fields: fields(s.fields) })),
      unused: fields(layout.unused),
    };
  }

  async save(module: ModuleName, body: LayoutBody) {
    const def = this.def(module);
    const defs = await this.customFields.definitions(module);
    const std = new Map(editableFields(def).map((f) => [f.name, f]));
    const custom = new Map(defs.map((d) => [CF + d.apiName, d]));
    const known = (k: string) => std.has(k) || custom.has(k);
    const labelOf = (k: string) => body.labels[k] ?? (std.get(k)?.label ?? custom.get(k)?.label ?? k);

    // Sections: named, no repeats, not the app's own; every field in one place at most.
    const seenSections = new Set<string>();
    const placed = new Set<string>();
    body.sections.forEach((s, i) => {
      const lower = s.name.toLowerCase();
      if ([...FIXED_SECTIONS].some((f) => f.toLowerCase() === lower)) fail(`sections.${i}.name`, `"${s.name}" is kept by the app; choose another name`);
      if (seenSections.has(lower)) fail(`sections.${i}.name`, `There are two sections called "${s.name}"`);
      seenSections.add(lower);
      s.fields.forEach((k, j) => {
        if (!known(k)) fail(`sections.${i}.fields.${j}`, `Unknown field ${k}`);
        if (placed.has(k)) fail(`sections.${i}.fields.${j}`, 'A field can sit in one place only');
        placed.add(k);
      });
    });
    const unused = new Set(body.unused);
    for (const k of unused) {
      if (!known(k)) fail(`unused.${k}`, `Unknown field ${k}`);
      const f = std.get(k);
      if (f && !removableStandard(def, f)) fail(`unused.${k}`, `${labelOf(k)} is a system field and stays on the layout`);
      if (placed.has(k)) fail(`unused.${k}`, `${labelOf(k)} is both on the layout and unused`);
    }

    for (const k of Object.keys(body.labels)) if (!known(k)) fail(`labels.${k}`, `Unknown field ${k}`);
    const wantRequired = new Set(body.required);
    for (const k of wantRequired) {
      if (!known(k)) fail(`required.${k}`, `Unknown field ${k}`);
      if (unused.has(k)) fail(`required.${k}`, `${labelOf(k)} is mandatory, so it must stay on the layout`);
      const f = std.get(k);
      if (f && !f.required && !canRequireStandard(f)) fail(`required.${k}`, `${labelOf(k)} cannot be mandatory`);
      if (custom.get(k)?.type === 'FORMULA') fail(`required.${k}`, `${labelOf(k)} is calculated, so it cannot be mandatory`);
    }
    const wantUnique = new Set(body.unique);
    for (const k of wantUnique) {
      if (!known(k)) fail(`unique.${k}`, `Unknown field ${k}`);
      const f = std.get(k);
      const d = custom.get(k);
      if (f && !canBeUniqueStandard(f)) fail(`unique.${k}`, `${labelOf(k)} cannot be unique`);
      if (d && !UNIQUE_CUSTOM_TYPES.includes(d.type)) fail(`unique.${k}`, `${labelOf(k)} cannot be unique`);
    }

    const current = await this.effective(module, true);
    await this.db.tx(async (tx) => {
      // A field becomes unique only if no two records share a value already.
      for (const k of wantUnique) {
        const already = std.has(k) ? current.unique.has(k) : !!custom.get(k)?.unique;
        if (already) continue;
        const dupes = await this.duplicates(tx, def, k);
        if (dupes.length) {
          throw AppError.conflict('DUPLICATES_EXIST', `${labelOf(k)} cannot be unique yet: more than one record has ${dupes.map((v) => `"${v}"`).join(', ')}`, { field: k, values: dupes });
        }
      }

      const p = RequestContext.principal();
      const data = {
        sections: body.sections as unknown as Prisma.InputJsonValue,
        labels: Object.fromEntries(Object.entries(body.labels).filter(([k, v]) => std.has(k) && v !== std.get(k)!.label)),
        uniqueFields: [...wantUnique].filter((k) => std.has(k)),
        requiredFields: [...wantRequired].filter((k) => std.has(k) && !std.get(k)!.required),
        unusedFields: [...unused],
        updatedBy: p.userId,
      };
      await tx.moduleLayout.upsert({ where: { tenantId_module: { tenantId: p.tenantId, module } }, create: { tenantId: p.tenantId, module, ...data }, update: data });

      // Custom fields keep their name, mandatory and unique flags on their definition.
      for (const [k, d] of custom) {
        const change: Partial<Pick<CustomFieldDefinition, 'label' | 'unique' | 'required'>> = {};
        const label = body.labels[k];
        if (label !== undefined && label !== d.label) change.label = label;
        if (wantUnique.has(k) !== d.unique) change.unique = wantUnique.has(k);
        if (d.type !== 'FORMULA' && wantRequired.has(k) !== d.required) change.required = wantRequired.has(k);
        if (Object.keys(change).length) await tx.customFieldDefinition.update({ where: { id: d.id }, data: change });
      }
    });
    this.customFields.forget(module);
    return this.editor(module);
  }

  /** Back to the app's default layout. Custom fields keep their own settings. */
  async reset(module: ModuleName) {
    this.def(module);
    await this.db.tx((tx) => tx.moduleLayout.deleteMany({ where: { module } }));
    return this.editor(module);
  }

  /** Values held by more than one live record (case and spaces ignored), a few at most. */
  private async duplicates(tx: Tx, def: ModuleDef, key: string): Promise<string[]> {
    const table = tableOf(def);
    const isCustom = key.startsWith(CF);
    const name = isCustom ? key.slice(CF.length) : key;
    if (!IDENT.test(table) || !IDENT.test(name)) return [];
    const col = isCustom ? Prisma.sql`("customFields"->>${name})` : Prisma.raw(`("${name}"::text)`);
    const rows = await tx.$queryRaw<{ v: string }[]>`
      SELECT lower(btrim(${col})) AS v FROM ${Prisma.raw(`"${table}"`)}
      WHERE ${col} IS NOT NULL AND btrim(${col}) <> '' AND "deletedAt" IS NULL
      GROUP BY 1 HAVING count(*) > 1 ORDER BY 1 LIMIT 3`;
    return rows.map((r) => r.v);
  }

  // ───────────── Enforcement ─────────────

  /**
   * On every save: standard fields the layout made mandatory need a value (a new record must fill them; an edit
   * may not clear them), and a unique standard field may not repeat another live record's value.
   */
  async enforce(tx: Tx, module: ModuleName, data: Record<string, unknown>, recordId?: string): Promise<void> {
    const layout = await this.effective(module);
    if (!layout.unique.size && !layout.required.size) return;
    const def = this.def(module);
    const labelOf = (name: string) => layout.labels[name] ?? def.fields.find((f) => f.name === name)?.label ?? name;
    const errors: { path: string; message: string }[] = [];
    for (const name of layout.required) {
      if ((recordId ? name in data : true) && isEmpty(data[name])) errors.push({ path: name, message: `${labelOf(name)} is required` });
    }
    if (errors.length) throw AppError.badRequest('VALIDATION_FAILED', errors.map((e) => e.message).join('; '), errors);

    const delegate = (tx as unknown as Record<string, { findFirst: (a: unknown) => Promise<unknown> }>)[def.delegate]!;
    for (const name of layout.unique) {
      const v = data[name];
      if (isEmpty(v)) continue;
      const match = typeof v === 'string' ? { equals: v.trim(), mode: 'insensitive' } : v;
      const other = await delegate.findFirst({ where: { [name]: match, deletedAt: null, ...(recordId ? { id: { not: recordId } } : {}) }, select: { id: true } });
      if (other) errors.push({ path: name, message: `Another record already has this ${labelOf(name)}` });
    }
    if (errors.length) throw AppError.badRequest('DUPLICATE_VALUE', errors.map((e) => e.message).join('; '), errors);
  }
}

/**
 * Lay out a module: the stored sections in their order with their fields; fields the organisation took off the
 * layout stay off (if they may); any other field not placed (new custom fields, fields added in an update) goes
 * to its default section; the default layout when nothing is stored.
 */
export function arrange(def: ModuleDef, defs: Pick<CustomFieldDefinition, 'apiName' | 'required'>[], stored: Stored | null): EffectiveLayout {
  const std = editableFields(def);
  const stdByName = new Map(std.map((f) => [f.name, f]));
  const keys = [...std.map((f) => f.name), ...defs.map((d) => CF + d.apiName)];
  const valid = new Set(keys);
  const home = (k: string) => (k.startsWith(CF) ? CUSTOM_SECTION : stdByName.get(k)!.section);
  const mayBeUnused = (k: string) => {
    const f = stdByName.get(k);
    return f ? removableStandard(def, f) : !defs.find((d) => CF + d.apiName === k)?.required;
  };

  const sections: { name: string; fields: string[] }[] = [];
  const placed = new Set<string>();
  const sectionFor = (name: string) => {
    let s = sections.find((x) => x.name === name);
    if (!s) { s = { name, fields: [] }; sections.push(s); }
    return s;
  };
  if (stored?.sections.length) {
    for (const s of stored.sections) {
      if (!s?.name || FIXED_SECTIONS.has(s.name)) continue;
      const target = sectionFor(s.name);
      for (const k of s.fields ?? []) if (valid.has(k) && !placed.has(k)) { target.fields.push(k); placed.add(k); }
    }
  } else {
    for (const name of def.sections) if (!FIXED_SECTIONS.has(name)) sectionFor(name);
  }
  const unused = (stored?.unused ?? []).filter((k) => valid.has(k) && !placed.has(k) && mayBeUnused(k));
  for (const k of unused) placed.add(k);
  for (const k of keys) if (!placed.has(k)) { sectionFor(home(k)).fields.push(k); placed.add(k); }

  const labels = Object.fromEntries(Object.entries(stored?.labels ?? {}).filter(([k, v]) => stdByName.has(k) && typeof v === 'string' && v.trim()));
  const unique = new Set((stored?.unique ?? []).filter((k) => { const f = stdByName.get(k); return !!f && canBeUniqueStandard(f); }));
  const required = new Set((stored?.required ?? []).filter((k) => { const f = stdByName.get(k); return !!f && canRequireStandard(f) && !unused.includes(k); }));
  return { sections, unused, labels, unique, required };
}

const fail = (path: string, message: string): never => { throw AppError.badRequest('VALIDATION_FAILED', message, [{ path, message }]); };

const FieldKey = z.string().regex(/^(customFields\.)?[A-Za-z_][A-Za-z0-9_]*$/, 'Unknown field');
const LayoutBody = z.object({
  sections: z.array(z.object({
    name: z.string().trim().min(1, 'Name the section').max(60),
    fields: z.array(FieldKey).max(200),
  }).strict()).min(1, 'Keep at least one section').max(30),
  labels: z.record(FieldKey, z.string().trim().min(1, 'A field needs a name').max(60)).default({}),
  unique: z.array(FieldKey).max(50).default([]),
  required: z.array(FieldKey).max(100).default([]),
  unused: z.array(FieldKey).max(200).default([]),
}).strict();
export type LayoutBody = z.infer<typeof LayoutBody>;

const ModuleParam = z.string().transform((m) => m.toUpperCase()).pipe(z.enum(MODULES));

@Controller('admin/layouts')
@RequireSystemPermission('settings.manage')
export class LayoutsController {
  constructor(private readonly layouts: LayoutsService) {}

  @Get(':module')
  get(@Param('module') module: string) { return this.layouts.editor(ModuleParam.parse(module) as ModuleName); }

  @Put(':module')
  save(@Param('module') module: string, @Body(new ZodPipe(LayoutBody)) body: LayoutBody) {
    return this.layouts.save(ModuleParam.parse(module) as ModuleName, body);
  }

  @Delete(':module')
  @HttpCode(200)
  reset(@Param('module') module: string) { return this.layouts.reset(ModuleParam.parse(module) as ModuleName); }
}
