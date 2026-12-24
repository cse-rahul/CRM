import { z } from 'zod';

/** The modules that print with templates. */
export const PRINT_MODULES = ['QUOTE', 'SALES_ORDER', 'INVOICE'] as const;
export type PrintModule = (typeof PRINT_MODULES)[number];

/** Line item columns a template can show, in any order and with its own headings. */
export const COLUMN_KEYS = ['index', 'description', 'hsnSac', 'quantity', 'unit', 'unitPrice', 'discountPercent', 'taxRate', 'taxable', 'taxAmount', 'total'] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export const COLUMN_LABELS: Record<ColumnKey, string> = {
  index: '#', description: 'Description', hsnSac: 'HSN/SAC', quantity: 'Qty', unit: 'Unit', unitPrice: 'Rate', discountPercent: 'Disc %',
  taxRate: 'GST %', taxable: 'Taxable', taxAmount: 'GST', total: 'Amount',
};
/** How wide each column is, in points; the description takes what is left. */
export const COLUMN_WIDTHS: Record<ColumnKey, number> = {
  index: 30, description: 0, hsnSac: 52, quantity: 40, unit: 40, unitPrice: 70, discountPercent: 40, taxRate: 36, taxable: 70, taxAmount: 60, total: 75,
};

/** Parts of the page a template can turn on or off. */
export const SECTION_KEYS = [
  'logo', 'companyAddress', 'billTo', 'shipTo', 'subject', 'endCustomer', 'microsoftTenant', 'placeOfSupply',
  'lineDetails', 'taxBreakdown', 'amountInWords', 'terms', 'notes', 'signature',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const SECTION_LABELS: Record<SectionKey, string> = {
  logo: 'Company logo', companyAddress: 'Company GSTIN and address', billTo: 'Bill to', shipTo: 'Ship to (when different)', subject: 'Subject',
  endCustomer: 'End customer', microsoftTenant: 'Microsoft tenant', placeOfSupply: 'Place of supply',
  lineDetails: 'Line details (licence term, warranty, discount)', taxBreakdown: 'CGST / SGST / IGST rows', amountInWords: 'Amount in words',
  terms: 'Terms and conditions', notes: 'Notes', signature: 'Signature block',
};

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour such as #1d4ed8');
const text = (max: number) => z.string().max(max, `At most ${max} characters`);

export const TemplateConfig = z.object({
  /** The big word at the top right, e.g. QUOTATION. Merge fields allowed. */
  title: text(80).min(1, 'Give the document a title'),
  accentColor: hex,
  font: z.enum(['Helvetica', 'Times-Roman', 'Courier']),
  /** Body text size in points. */
  fontSize: z.number().min(7).max(12),
  /** Under the title, one line each; a line whose merge fields are all empty is left out. */
  headerLines: text(1000),
  /** Under the company name, e.g. a tagline, phone and email. */
  headerText: text(1000),
  /** Before the line items, e.g. "Dear {{Contact.firstName}}, we are pleased to quote…". */
  introText: text(3000),
  /** After the totals, e.g. bank details or payment instructions. */
  closingText: text(3000),
  /** Over the signature line. */
  signatureText: text(200),
  /** At the foot of every page. */
  footerText: text(300),
  sections: z.record(z.enum(SECTION_KEYS), z.boolean()),
  columns: z.array(z.object({ key: z.enum(COLUMN_KEYS), label: text(30) })).min(1, 'Show at least one column').max(COLUMN_KEYS.length)
    .refine((c) => new Set(c.map((x) => x.key)).size === c.length, 'Each column once')
    .refine((c) => c.some((x) => x.key === 'description'), 'Keep the description column'),
}).strict();
export type TemplateConfig = z.infer<typeof TemplateConfig>;

const column = (key: ColumnKey) => ({ key, label: COLUMN_LABELS[key] });
const ALL_ON = Object.fromEntries(SECTION_KEYS.map((k) => [k, true])) as Record<SectionKey, boolean>;

/** The standard layout of each module: what prints when the organisation has no template. */
export function standardTemplate(module: PrintModule): TemplateConfig {
  const base = {
    accentColor: '#0f172a', font: 'Helvetica' as const, fontSize: 9, headerText: '', introText: '', closingText: '',
    signatureText: 'For {{Company.legalName}}',
    columns: (['index', 'description', 'hsnSac', 'quantity', 'unitPrice', 'taxRate', 'taxable'] as ColumnKey[]).map(column),
  };
  const subscription = 'Subscription {{Document.subscriptionStart}} to {{Document.subscriptionEnd}}';
  if (module === 'QUOTE') {
    return {
      ...base, title: 'QUOTATION',
      headerLines: ['{{Document.number}} · version {{Version}}', 'Date {{Document.quoteDate}}', 'Valid until {{Document.validUntil}}', subscription].join('\n'),
      footerText: 'Version {{Version}} printed {{Today}} · Nimit360',
      sections: { ...ALL_ON, placeOfSupply: false, amountInWords: false, signature: false },
    };
  }
  if (module === 'SALES_ORDER') {
    return {
      ...base, title: 'SALES ORDER',
      headerLines: ['Order {{Document.number}}', 'Date {{Document.orderDate}}', 'Customer PO {{Document.customerPoNumber}}', subscription].join('\n'),
      footerText: 'Printed {{Today}} · Nimit360',
      sections: { ...ALL_ON, amountInWords: false, signature: false },
    };
  }
  return {
    ...base, title: 'PROFORMA INVOICE',
    headerLines: ['Proforma invoice {{Document.number}}', 'Not a tax invoice', 'Date {{Document.invoiceDate}}', 'Due {{Document.dueDate}}', subscription].join('\n'),
    footerText: 'Printed {{Today}} · This is a computer-generated document · Nimit360',
    sections: ALL_ON,
  };
}

/** A stored design read back: missing keys (a design saved before they existed) take the standard value. */
export function withDefaults(module: PrintModule, raw: unknown): TemplateConfig {
  const std = standardTemplate(module);
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<TemplateConfig>;
  const parsed = TemplateConfig.safeParse({ ...std, ...r, sections: { ...std.sections, ...(r.sections ?? {}) } });
  return parsed.success ? parsed.data : std;
}

const FIELD = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;

/**
 * Text with {{Merge.fields}} filled in. Line by line: a line whose merge fields are all empty is dropped, so
 * "Valid until {{Document.validUntil}}" disappears on a quote without one. Unknown fields print empty.
 */
export function fill(template: string, merge: Record<string, string>): string {
  if (!template) return '';
  return template.split('\n').flatMap((line) => {
    const keys = [...line.matchAll(FIELD)].map((m) => m[1]!);
    if (keys.length && keys.every((k) => !merge[k])) return [];
    return [line.replace(FIELD, (_m, k: string) => merge[k] ?? '')];
  }).join('\n');
}
