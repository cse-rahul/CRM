import type { ReactNode } from 'react';
import { formatCustomValue } from '@/components/CustomFieldInput';
import { formatCalendarDate, formatDateTime, inr, stateName } from './format';
import type { Address, CustomField, FieldMeta, ModuleMeta, RecordRow } from './types';
import { WebLink } from './web';

const CUSTOMER_KIND: Record<string, string> = { REGULAR: 'Regular', SEZ: 'SEZ', OVERSEAS: 'Overseas' };
const PRODUCT_TYPE: Record<string, string> = { SERVICE: 'Service', GOODS: 'Goods' };
const TAX_MODE: Record<string, string> = { INTRA: 'Intra-state (CGST + SGST)', INTER: 'Inter-state (IGST)', ZERO_RATED: 'Zero-rated (LUT)' };

/** Whether a module's button shows: Settings → Buttons can turn it off for everyone or some profiles. */
export const buttonOn = (meta: Pick<ModuleMeta, 'buttons'>, button: string) => meta.buttons?.[button] !== false;

/** Display text of a lookup target: { id, name } or { id, number, subject } or { id, code, legalName }. */
/**
 * Whether a field applies, given the record's current values (e.g. stock fields only for hardware). A field shown
 * by another applies only while that one does: the Microsoft tenant follows the publisher, which follows Software.
 */
export function isFieldVisible(field: Pick<FieldMeta, 'visibleWhen' | 'defaultValue'>, values: Record<string, unknown>, all?: Pick<FieldMeta, 'name' | 'defaultValue' | 'visibleWhen'>[], depth = 0): boolean {
  const w = field.visibleWhen;
  if (!w) return true;
  const parent = all?.find((f) => f.name === w.field);
  const v = values[w.field] ?? parent?.defaultValue;
  if (v == null || !w.in.includes(String(v))) return false;
  return !parent?.visibleWhen || depth > 5 || isFieldVisible(parent, values, all, depth + 1);
}

export function lookupText(target: unknown): string {
  if (!target || typeof target !== 'object') return '';
  const t = target as Record<string, unknown>;
  if (typeof t.primaryDomain === 'string') return t.primaryDomain;
  if (typeof t.name === 'string') return t.name;
  return ['number', 'subject', 'title', 'code', 'legalName'].map((k) => t[k]).filter((v) => typeof v === 'string' && v).join(' · ');
}

/** The record's display name from its module's title fields. */
export function recordTitle(meta: Pick<ModuleMeta, 'titleFields'>, row: Record<string, unknown>): string {
  return meta.titleFields.map((f) => row[f]).filter((v) => typeof v === 'string' && v).join(' · ') || 'Untitled';
}

export function formatAddress(a: Address | null | undefined): string {
  if (!a) return '';
  return [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' '), stateName(a.stateCode)].filter(Boolean).join('\n');
}

/** Plain-text value of a standard field, for lists, detail pages and exports. */
export function formatValue(field: FieldMeta, row: Record<string, unknown>): string {
  const v = row[field.name];
  if (field.type === 'lookup') return field.lookup ? lookupText(row[field.lookup.relation]) || '' : '';
  if (v === null || v === undefined || v === '') return '';
  switch (field.type) {
    case 'currency': return inr(String(v));
    case 'percent': return `${Number(v)}%`;
    case 'quantity': return String(Number(v));
    case 'date': return formatCalendarDate(String(v));
    case 'datetime': return formatDateTime(String(v));
    case 'boolean': return v ? 'Yes' : 'No';
    case 'state': return `${stateName(String(v))} (${String(v)})`;
    case 'address': return formatAddress(v as Address);
    case 'picklist':
      if (field.name === 'customerKind') return CUSTOMER_KIND[String(v)] ?? String(v);
      if (field.name === 'productType') return PRODUCT_TYPE[String(v)] ?? String(v);
      return String(v);
    case 'text':
      if (field.name === 'taxMode') return TAX_MODE[String(v)] ?? String(v);
      return String(v);
    default: return String(v);
  }
}

export function formatCustom(field: CustomField, row: RecordRow): string {
  const text = formatCustomValue(field, row.customFields?.[field.apiName]);
  return text === '—' ? '' : text;
}

/** Badge colour for status-like picklists. */
export function statusTone(value: unknown): 'slate' | 'brand' | 'green' | 'amber' | 'red' | 'sky' | 'violet' {
  const v = String(value ?? '').toLowerCase();
  if (/partially/.test(v)) return 'amber';
  if (/(won|accepted|issued|confirmed|delivered|converted|customer|hot|^active$|^received$|^paid$|^completed$|^held$)/.test(v)) return 'green';
  if (/(in stock|add-on|renewal)/.test(v)) return 'sky';
  if (/(lost|rejected|cancel|junk|expired|not qualified|cold|damaged|terminated)/.test(v)) return 'red';
  if (/(sent|contacted|pre-qualified|warm|negotiation|proposal|in progress|waiting)/.test(v)) return 'amber';
  if (/(new|draft|open|qualification|planned|not started)/.test(v)) return 'brand';
  return 'slate';
}

export const STATUS_FIELDS = new Set(['leadStatus', 'status', 'accountType', 'rating']);

/** Node for a list cell or a detail value; links lookups to their record. */
export function renderValue(field: FieldMeta, row: Record<string, unknown>, link?: (path: string, id: string, text: string) => ReactNode): ReactNode {
  if (field.type === 'lookup' && field.lookup) {
    const target = row[field.lookup.relation] as { id?: string } | null | undefined;
    const text = lookupText(target);
    if (!text) return '';
    return field.lookup.path && target?.id && link ? link(field.lookup.path, target.id, text) : text;
  }
  if (field.type === 'url' && row[field.name]) return <WebLink value={row[field.name]} />;
  return formatValue(field, row);
}

/** Node for a custom field's value: web addresses open as links. */
export function renderCustom(field: CustomField, row: RecordRow): ReactNode {
  const v = row.customFields?.[field.apiName];
  if (field.type === 'URL' && v) return <WebLink value={v} />;
  return formatCustom(field, row);
}
