import { Injectable } from '@nestjs/common';
import type { CustomFieldDefinition } from '@prisma/client';
import { AccessService, CF } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { LayoutsService } from '../layouts/layouts';
import type { FieldDef } from '../records/fields';
import { moduleDef, type ModuleDef } from '../records/module-def';
import { AppError } from '../errors/app-error';

export const ADDRESS_PARTS = [
  { part: 'line1', label: 'Line 1', required: true },
  { part: 'line2', label: 'Line 2', required: false },
  { part: 'city', label: 'City', required: true },
  { part: 'stateCode', label: 'State', required: true },
  { part: 'pincode', label: 'PIN code', required: true },
  { part: 'country', label: 'Country', required: false },
] as const;
export type AddressPart = (typeof ADDRESS_PARTS)[number]['part'];

/** One column of an export, or one field an import column can fill. */
export interface TransferColumn {
  /** 'name', 'billingAddress.city', 'customFields.region' or 'recordNo'. */
  key: string;
  label: string;
  /** Standard field type, or the custom field's type. */
  type: string;
  field?: FieldDef;
  custom?: CustomFieldDefinition;
  part?: AddressPart;
  /** Required when an import creates a record. */
  required: boolean;
  /** An import can write it (the caller may edit it, and it is not computed). */
  importable: boolean;
  /** Can find the record to update: the Record ID and text-like fields. */
  matchable: boolean;
  options?: readonly string[];
  /** Lookup target module (standard or custom lookup). */
  lookup?: string;
}

const MATCH_TYPES = new Set(['text', 'email', 'phone', 'gstin', 'pan', 'TEXT', 'EMAIL', 'PHONE']);

/** Modules whose records carry line items, GST and document numbers: export only. */
export const isImportable = (def: ModuleDef) => !def.features?.lines;

/**
 * The columns a person may move in and out of a module: fields their profile hides never appear; read-only ones
 * export but do not import. Names, mandatory fields and picklist values follow the organisation's layout.
 */
@Injectable()
export class TransferColumnsService {
  constructor(
    private readonly access: AccessService,
    private readonly customFields: CustomFieldsService,
    private readonly layouts: LayoutsService,
  ) {}

  def(module: ModuleName): ModuleDef {
    const def = moduleDef(module);
    if (!def) throw AppError.notFound('Unknown module');
    return def;
  }

  async columns(module: ModuleName): Promise<TransferColumn[]> {
    const def = this.def(module);
    const [fa, layout, defs] = await Promise.all([
      this.access.fieldAccess(module), this.layouts.effective(module), this.customFields.definitions(module),
    ]);
    const access = (k: string) => fa.get(k) ?? 'WRITE';
    const out: TransferColumn[] = [];
    const recordNo = def.fields.find((f) => f.name === 'recordNo');
    if (recordNo && access('recordNo') !== 'HIDDEN') {
      out.push({ key: 'recordNo', label: recordNo.label, type: 'text', field: recordNo, required: false, importable: false, matchable: true });
    }
    // Layout order: the fields as people see them on the form, then the rest (system fields).
    const order = new Map<string, number>();
    let i = 0;
    for (const s of layout.sections) for (const col of s.columns) for (const k of col) order.set(k, i++);
    const fields = [...def.fields].filter((f) => f.name !== 'recordNo')
      .sort((a, b) => (order.get(a.name) ?? 1e6) - (order.get(b.name) ?? 1e6));
    for (const f of fields) {
      const a = access(f.name);
      if (a === 'HIDDEN') continue;
      const label = layout.labels[f.name] ?? f.label;
      const importable = !f.readOnly && a === 'WRITE';
      if (f.type === 'address') {
        for (const p of ADDRESS_PARTS) {
          out.push({
            key: `${f.name}.${p.part}`, label: `${label}: ${p.label}`, type: p.part === 'stateCode' ? 'state' : 'text',
            field: f, part: p.part, required: false, importable, matchable: false,
          });
        }
        continue;
      }
      out.push({
        key: f.name, label, type: f.type, field: f,
        required: importable && (!!f.required || layout.required.has(f.name)),
        importable, matchable: MATCH_TYPES.has(f.type),
        ...(f.type === 'picklist' ? { options: layout.options[f.name] ?? f.options ?? [] } : {}),
        ...(f.lookup ? { lookup: f.lookup.module } : {}),
      });
    }
    for (const d of defs) {
      const key = CF + d.apiName;
      const a = access(key);
      if (a === 'HIDDEN') continue;
      const o = (d.options ?? {}) as { values?: string[]; targetModule?: string };
      out.push({
        key, label: d.label, type: d.type, custom: d,
        required: d.required && d.type !== 'FORMULA' && a === 'WRITE',
        importable: d.type !== 'FORMULA' && a === 'WRITE',
        matchable: MATCH_TYPES.has(d.type) || d.type === 'NUMBER',
        ...(o.values ? { options: o.values } : {}),
        ...(o.targetModule ? { lookup: o.targetModule } : {}),
      });
    }
    return out;
  }
}
