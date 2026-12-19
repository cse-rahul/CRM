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
  /** Editable sections in order, each with its field keys (standard names or customFields.<apiName>). */
  sections: { name: string; fields: string[] }[];
  /** Renamed standard fields. */
  labels: Record<string, string>;
  /** Standard fields that must be unique. */
  unique: Set<string>;
}

interface StoredSection { name: string; fields: string[] }

const tableOf = (def: ModuleDef) => def.delegate.charAt(0).toUpperCase() + def.delegate.slice(1);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Module layouts (Settings → Layouts): the organisation decides the order of sections, which fields sit in each
 * and in what order, renames fields and marks fields unique. Forms, detail pages, lists and filters read the
 * result through /meta. Custom fields keep their label and unique flag on their own definition.
 */
@Injectable()
export class LayoutsService {
  constructor(private readonly db: DatabaseService, private readonly customFields: CustomFieldsService) {}

  private def(module: ModuleName): ModuleDef {
    const def = moduleDef(module);
    if (!def) throw AppError.notFound('Unknown module');
    return def;
  }

  /** Fields the layout arranges: standard fields outside the fixed sections. */
  private editableFields(def: ModuleDef): FieldDef[] {
    return def.fields.filter((f) => !FIXED_SECTIONS.has(f.section));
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
    return arrange(def, defs, row ? { sections: row.sections as unknown as StoredSection[], labels: row.labels as Record<string, string>, unique: row.uniqueFields } : null);
  }

  // ───────────── Admin ─────────────

  /** Everything the layout editor shows: sections with their fields, current and default names, unique flags. */
  async editor(module: ModuleName) {
    const def = this.def(module);
    const layout = await this.effective(module, true);
    const defs = await this.customFields.definitions(module);
    const byKey = new Map<string, Record<string, unknown>>();
    for (const f of this.editableFields(def)) {
      byKey.set(f.name, {
        key: f.name, label: layout.labels[f.name] ?? f.label, defaultLabel: f.label, type: f.type, custom: false,
        required: !!f.required, unique: layout.unique.has(f.name), canBeUnique: UNIQUE_STANDARD_TYPES.includes(f.type) && !f.readOnly,
      });
    }
    for (const d of defs) {
      byKey.set(CF + d.apiName, {
        key: CF + d.apiName, label: d.label, defaultLabel: d.label, type: d.type, custom: true,
        required: d.required, unique: d.unique, canBeUnique: UNIQUE_CUSTOM_TYPES.includes(d.type),
      });
    }
    return {
      module, label: def.label, plural: def.plural,
      sections: layout.sections.map((s) => ({ name: s.name, fields: s.fields.map((k) => byKey.get(k)!).filter(Boolean) })),
    };
  }

  async save(module: ModuleName, body: LayoutBody) {
    const def = this.def(module);
    const defs = await this.customFields.definitions(module);
    const std = new Map(this.editableFields(def).map((f) => [f.name, f]));
    const custom = new Map(defs.map((d) => [CF + d.apiName, d]));
    const known = (k: string) => std.has(k) || custom.has(k);

    // Sections: named, no repeats, not the app's own; every field once.
    const seenSections = new Set<string>();
    const placed = new Set<string>();
    body.sections.forEach((s, i) => {
      const lower = s.name.toLowerCase();
      if (FIXED_SECTIONS.has(s.name) || [...FIXED_SECTIONS].some((f) => f.toLowerCase() === lower)) fail(`sections.${i}.name`, `"${s.name}" is kept by the app; choose another name`);
      if (seenSections.has(lower)) fail(`sections.${i}.name`, `There are two sections called "${s.name}"`);
      seenSections.add(lower);
      s.fields.forEach((k, j) => {
        if (!known(k)) fail(`sections.${i}.fields.${j}`, `Unknown field ${k}`);
        if (placed.has(k)) fail(`sections.${i}.fields.${j}`, 'A field can sit in one place only');
        placed.add(k);
      });
    });

    for (const k of Object.keys(body.labels)) if (!known(k)) fail(`labels.${k}`, `Unknown field ${k}`);
    const labelOf = (k: string) => body.labels[k] ?? (std.get(k)?.label ?? custom.get(k)?.label ?? k);
    for (const k of body.unique) {
      if (!known(k)) fail(`unique.${k}`, `Unknown field ${k}`);
      const f = std.get(k);
      const d = custom.get(k);
      if (f && (!UNIQUE_STANDARD_TYPES.includes(f.type) || f.readOnly)) fail(`unique.${k}`, `${labelOf(k)} cannot be unique`);
      if (d && !UNIQUE_CUSTOM_TYPES.includes(d.type)) fail(`unique.${k}`, `${labelOf(k)} cannot be unique`);
    }

    const current = await this.effective(module, true);
    const wantUnique = new Set(body.unique);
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

      const stdLabels = Object.fromEntries(Object.entries(body.labels).filter(([k, v]) => std.has(k) && v !== std.get(k)!.label));
      const p = RequestContext.principal();
      const data = {
        sections: body.sections as unknown as Prisma.InputJsonValue,
        labels: stdLabels,
        uniqueFields: [...wantUnique].filter((k) => std.has(k)),
        updatedBy: p.userId,
      };
      await tx.moduleLayout.upsert({
        where: { tenantId_module: { tenantId: p.tenantId, module } },
        create: { tenantId: p.tenantId, module, ...data },
        update: data,
      });

      // Custom fields keep their name and unique flag on their definition.
      for (const [k, d] of custom) {
        const label = body.labels[k];
        const unique = wantUnique.has(k);
        const change: Partial<Pick<CustomFieldDefinition, 'label' | 'unique'>> = {};
        if (label !== undefined && label !== d.label) change.label = label;
        if (unique !== d.unique) change.unique = unique;
        if (Object.keys(change).length) await tx.customFieldDefinition.update({ where: { id: d.id }, data: change });
      }
    });
    this.customFields.forget(module);
    return this.editor(module);
  }

  /** Back to the app's default layout: sections, order and standard names. Custom fields keep their own settings. */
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

  /** Refuse a write that would give a unique standard field a value another live record already has. */
  async assertUnique(tx: Tx, module: ModuleName, data: Record<string, unknown>, recordId?: string): Promise<void> {
    const layout = await this.effective(module);
    if (!layout.unique.size) return;
    const def = this.def(module);
    const delegate = (tx as unknown as Record<string, { findFirst: (a: unknown) => Promise<unknown> }>)[def.delegate]!;
    const errors: { path: string; message: string }[] = [];
    for (const name of layout.unique) {
      const v = data[name];
      if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) continue;
      const match = typeof v === 'string' ? { equals: v.trim(), mode: 'insensitive' } : v;
      const other = await delegate.findFirst({ where: { [name]: match, deletedAt: null, ...(recordId ? { id: { not: recordId } } : {}) }, select: { id: true } });
      if (other) {
        const label = layout.labels[name] ?? def.fields.find((f) => f.name === name)?.label ?? name;
        errors.push({ path: name, message: `Another record already has this ${label}` });
      }
    }
    if (errors.length) throw AppError.badRequest('DUPLICATE_VALUE', errors.map((e) => e.message).join('; '), errors);
  }
}

/**
 * Lay out a module: the stored sections in their order with their fields, any field not placed (new custom
 * fields, fields added in an update) in its default section, and the default layout when nothing is stored.
 */
export function arrange(def: ModuleDef, defs: Pick<CustomFieldDefinition, 'apiName'>[], stored: { sections: StoredSection[]; labels: Record<string, string>; unique: string[] } | null): EffectiveLayout {
  const std = def.fields.filter((f) => !FIXED_SECTIONS.has(f.section));
  const stdNames = new Set(std.map((f) => f.name));
  const keys = [...std.map((f) => f.name), ...defs.map((d) => CF + d.apiName)];
  const valid = new Set(keys);
  const home = (k: string) => (k.startsWith(CF) ? CUSTOM_SECTION : std.find((f) => f.name === k)!.section);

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
  for (const k of keys) if (!placed.has(k)) { sectionFor(home(k)).fields.push(k); placed.add(k); }

  const labels = Object.fromEntries(Object.entries(stored?.labels ?? {}).filter(([k, v]) => stdNames.has(k) && typeof v === 'string' && v.trim()));
  const unique = new Set((stored?.unique ?? []).filter((k) => {
    const f = std.find((x) => x.name === k);
    return !!f && UNIQUE_STANDARD_TYPES.includes(f.type) && !f.readOnly;
  }));
  return { sections, labels, unique };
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
