import { GST_STATES } from '@crm/gst';
import { Prisma } from '@prisma/client';
import { z, type ZodTypeAny } from 'zod';
import { zAmount, zGstin, zUuid } from '../validation/zod';
import { isWebAddress, WEB_ADDRESS_MESSAGE, withScheme } from './web-address';

/**
 * Standard field metadata. One definition drives request validation, Prisma conversion, JSON output,
 * list filters and sorting, and the metadata the web app builds its forms, lists and detail pages from.
 */
export type FieldType =
  | 'text' | 'textarea' | 'email' | 'phone' | 'url'
  | 'integer' | 'currency' | 'percent' | 'quantity'
  | 'date' | 'datetime' | 'boolean' | 'picklist'
  | 'lookup' | 'state' | 'gstin' | 'pan' | 'address';

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  /** Required when creating. */
  required?: boolean;
  maxLength?: number;
  /** Largest value of an integer field. */
  max?: number;
  options?: readonly string[];
  /**
   * The organisation may add and remove this picklist's values (Settings → Modules and fields). `set` shares one
   * list between modules (a lead's source carries to its contact and deal); `keep` are values the app itself
   * writes or reads, which cannot be removed. Other picklists keep the app's values.
   */
  editableOptions?: { set?: string; keep?: readonly string[] };
  /** For lookups: target module and the Prisma relation that holds the target. */
  lookup?: { module: string; relation: string };
  /** Set by the system (numbers, totals, conversion links): shown, never accepted from clients. */
  readOnly?: boolean;
  /** Form and detail page section. */
  section: string;
  /** Shown as a list column by default. */
  list?: boolean;
  filterable?: boolean;
  sortable?: boolean;
  hint?: string;
  /** Value used by the form for a new record. */
  defaultValue?: unknown;
  /**
   * Lookups in one group are one picker on forms: 'who' (the contact or lead a task or meeting is with) and 'what'
   * (the account, deal or document it is about). Each stays its own field for lists, filters, import and export.
   */
  group?: 'who' | 'what';
  /** Shown only when another field has one of these values (forms and detail pages). */
  visibleWhen?: { field: string; in: readonly string[] };
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const zAddress = z.object({
  line1: z.string().trim().max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100),
  stateCode: z.string().refine((c) => c in GST_STATES, 'Unknown GST state code'),
  pincode: z.string().regex(/^\d{6}$/, 'PIN code has 6 digits'),
  country: z.string().length(2).default('IN'),
}).strict();

/** Numbers may arrive as JSON numbers from scripts; decimals are kept as strings from here on. */
const numText = (re: RegExp, message: string) =>
  z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(re, message));

const zDate = z.string().regex(ISO_DATE, 'Use a date as YYYY-MM-DD').refine(
  (v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v,
  'Not a real date',
);

function base(f: FieldDef): ZodTypeAny {
  switch (f.type) {
    case 'text': return z.string().trim().max(f.maxLength ?? 255);
    case 'textarea': return z.string().max(f.maxLength ?? 32_000);
    case 'email': return z.string().trim().toLowerCase().email().max(254);
    case 'phone': return z.string().trim().max(30).regex(/^[+0-9 ()./-]*$/, 'Use digits, spaces and + ( ) -');
    case 'url': return z.preprocess((v) => (typeof v === 'string' ? withScheme(v) : v), z.string().max(300, 'At most 300 characters').refine(isWebAddress, WEB_ADDRESS_MESSAGE));
    case 'integer': return z.preprocess((v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v), z.number().int().min(0).max(f.max ?? 2_000_000_000));
    case 'currency': return z.preprocess((v) => (typeof v === 'number' ? v.toFixed(2) : v), zAmount);
    case 'percent': return numText(/^\d{1,3}(\.\d{1,2})?$/, 'Use a percentage like 18 or 12.5').refine((v) => Number(v) <= 100, 'At most 100');
    case 'quantity': return numText(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity with up to 3 decimals');
    case 'date': return zDate;
    case 'datetime': return z.string().datetime({ offset: true });
    case 'boolean': return z.boolean();
    // The organisation's own values are checked on save (LayoutsService.enforce).
    case 'picklist': return f.editableOptions ? z.string().trim().min(1).max(100) : z.enum(f.options as [string, ...string[]]);
    case 'lookup': return zUuid;
    case 'state': return z.string().refine((c) => c in GST_STATES, 'Unknown GST state code');
    case 'gstin': return zGstin;
    case 'pan': return z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'A PAN looks like ABCDE1234F');
    case 'address': return zAddress;
  }
}

/** Request body schema: required fields must be present on create; on update everything is optional. */
export function inputSchema(fields: readonly FieldDef[], mode: 'create' | 'update', extra: z.ZodRawShape = {}) {
  const shape: z.ZodRawShape = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    let s = base(f);
    if (f.required) {
      if (f.type === 'text' || f.type === 'textarea') s = (s as z.ZodString).min(1, `${f.label} is required`);
      shape[f.name] = mode === 'create' ? s : s.optional();
    } else {
      shape[f.name] = s.nullable().optional();
    }
  }
  return z.object({ ...shape, customFields: z.record(z.unknown()).optional(), ...extra }).strict();
}

const DECIMAL_TYPES: FieldType[] = ['currency', 'percent', 'quantity'];
const SCALE: Partial<Record<FieldType, number>> = { currency: 2, percent: 2, quantity: 3 };

/** Validated input → Prisma data. */
export function toData(fields: readonly FieldDef[], input: Record<string, unknown>): Record<string, unknown> {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    const f = byName.get(k);
    if (!f) {
      if (k === 'customFields') out[k] = v as Prisma.InputJsonValue;
      continue; // module extras (lines…) are handled by hooks
    }
    if (v === null) out[k] = f.type === 'address' ? Prisma.DbNull : null;
    else if (DECIMAL_TYPES.includes(f.type)) out[k] = new Prisma.Decimal(String(v));
    else if (f.type === 'date') out[k] = new Date(`${String(v)}T00:00:00Z`);
    else if (f.type === 'datetime') out[k] = new Date(String(v));
    else out[k] = v;
  }
  return out;
}

const isDecimal = (v: unknown): v is Prisma.Decimal => v instanceof Prisma.Decimal || (typeof v === 'object' && v !== null && 'toFixed' in v && 'd' in v);

/** Row → JSON: decimals as fixed strings, calendar dates as YYYY-MM-DD. */
export function serialize(fields: readonly FieldDef[], row: Record<string, unknown>): Record<string, unknown> {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const f = byName.get(k);
    if (v instanceof Date && f?.type === 'date') out[k] = v.toISOString().slice(0, 10);
    else if (isDecimal(v)) out[k] = v.toFixed(f ? SCALE[f.type] ?? 2 : 2);
    else out[k] = v;
  }
  return out;
}

export type FilterKind = 'string' | 'number' | 'date' | 'datetime' | 'uuid' | 'boolean';

/** List filter kind of a standard field, or null when it cannot be filtered. */
export function filterKind(f: FieldDef): FilterKind | null {
  if (f.filterable === false) return null;
  switch (f.type) {
    case 'textarea': case 'address': return null;
    case 'integer': case 'currency': case 'percent': case 'quantity': return 'number';
    case 'date': return 'date';
    case 'datetime': return 'datetime';
    case 'lookup': return 'uuid';
    case 'boolean': return 'boolean';
    default: return 'string';
  }
}

export function isSortable(f: FieldDef): boolean {
  if (f.sortable !== undefined) return f.sortable;
  return !['textarea', 'address', 'lookup', 'boolean'].includes(f.type);
}

