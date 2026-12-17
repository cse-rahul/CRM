import { z } from 'zod';
import { RECORD_MODULES, LOOKUP_TARGETS } from '../core/custom-fields/registry';
import type { FieldDef } from '../core/records/fields';
import { allModuleDefs, registerModule, type ModuleDef } from '../core/records/module-def';
import { zAmount, zUuid } from '../core/validation/zod';

/**
 * Standard fields of every business module. Admins add their own as custom fields (Settings → Custom fields);
 * these definitions are what the API validates and what the web app renders.
 */

export const SALUTATIONS = ['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.'] as const;
export const LEAD_SOURCES = [
  'Advertisement', 'Cold Call', 'Employee Referral', 'External Referral', 'Partner', 'Public Relations',
  'Seminar', 'Trade Show', 'Web Download', 'Web Research', 'Website', 'Chat', 'Email', 'IndiaMART', 'Other',
] as const;
export const LEAD_STATUSES = [
  'New', 'Attempted to Contact', 'Contacted', 'Contact in Future', 'Pre-Qualified', 'Not Qualified', 'Junk Lead', 'Lost Lead', 'Converted',
] as const;
export const RATINGS = ['Hot', 'Warm', 'Cold'] as const;
export const ACCOUNT_TYPES = [
  'Prospect', 'Customer', 'Partner', 'Reseller', 'Distributor', 'Vendor', 'Competitor', 'Investor', 'Other',
] as const;
export const CUSTOMER_KINDS = ['REGULAR', 'SEZ', 'OVERSEAS'] as const;
export const DEAL_TYPES = ['New Business', 'Existing Business', 'Renewal', 'Upsell'] as const;
export const PRODUCT_TYPES = ['SERVICE', 'GOODS'] as const;
export const QUOTE_STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'] as const;
export const ORDER_STATUSES = ['Draft', 'Confirmed', 'Delivered', 'Cancelled'] as const;
export const INVOICE_STATUSES = ['Draft', 'Issued', 'Cancelled'] as const;

const owner = (section: string): FieldDef => ({
  name: 'ownerId', label: 'Owner', type: 'lookup', lookup: { module: 'USER', relation: 'owner' }, section, list: true,
});
const territory = (section: string): FieldDef => ({
  name: 'territoryId', label: 'Territory', type: 'lookup', lookup: { module: 'TERRITORY', relation: 'territory' }, section,
});
const SYSTEM: FieldDef[] = [
  { name: 'createdAt', label: 'Created', type: 'datetime', readOnly: true, section: 'System' },
  { name: 'updatedAt', label: 'Modified', type: 'datetime', readOnly: true, section: 'System' },
];

// ─────────────── Leads ───────────────

const LEAD: ModuleDef = {
  module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads', delegate: 'lead',
  titleFields: ['name'], searchFields: ['name', 'company', 'email', 'phone', 'mobile'],
  territory: true, sections: ['Lead information', 'Address', 'Description', 'Conversion', 'System'],
  related: [],
  features: { actions: ['convert'] },
  fields: [
    { name: 'salutation', label: 'Salutation', type: 'picklist', options: SALUTATIONS, section: 'Lead information' },
    { name: 'firstName', label: 'First name', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'lastName', label: 'Last name', type: 'text', maxLength: 100, required: true, section: 'Lead information' },
    { name: 'name', label: 'Lead name', type: 'text', readOnly: true, section: 'Lead information', list: true },
    { name: 'company', label: 'Company', type: 'text', maxLength: 200, section: 'Lead information', list: true },
    { name: 'title', label: 'Designation', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'email', label: 'Email', type: 'email', section: 'Lead information', list: true },
    { name: 'phone', label: 'Phone', type: 'phone', section: 'Lead information', list: true },
    { name: 'mobile', label: 'Mobile', type: 'phone', section: 'Lead information' },
    { name: 'website', label: 'Website', type: 'url', section: 'Lead information' },
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, section: 'Lead information', list: true },
    { name: 'leadStatus', label: 'Lead status', type: 'picklist', options: LEAD_STATUSES, section: 'Lead information', list: true, defaultValue: 'New' },
    { name: 'industry', label: 'Industry', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'annualRevenue', label: 'Annual revenue', type: 'currency', section: 'Lead information' },
    { name: 'employees', label: 'No. of employees', type: 'integer', section: 'Lead information' },
    { name: 'rating', label: 'Rating', type: 'picklist', options: RATINGS, section: 'Lead information' },
    { name: 'gstin', label: 'GSTIN', type: 'gstin', section: 'Lead information' },
    owner('Lead information'),
    territory('Lead information'),
    { name: 'address', label: 'Address', type: 'address', section: 'Address' },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    { name: 'convertedAt', label: 'Converted', type: 'datetime', readOnly: true, section: 'Conversion' },
    { name: 'convertedAccountId', label: 'Converted account', type: 'text', readOnly: true, filterable: false, section: 'Conversion' },
    { name: 'convertedContactId', label: 'Converted contact', type: 'text', readOnly: true, filterable: false, section: 'Conversion' },
    { name: 'convertedDealId', label: 'Converted deal', type: 'text', readOnly: true, filterable: false, section: 'Conversion' },
    ...SYSTEM,
  ],
};

// ─────────────── Accounts ───────────────

const ACCOUNT: ModuleDef = {
  module: 'ACCOUNT', path: 'accounts', label: 'Account', plural: 'Accounts', delegate: 'account',
  titleFields: ['name'], searchFields: ['name'],
  territory: true, sections: ['Account information', 'Tax', 'Address', 'Description', 'System'],
  related: [
    { module: 'CONTACT', field: 'accountId', label: 'Contacts' },
    { module: 'DEAL', field: 'accountId', label: 'Deals' },
    { module: 'QUOTE', field: 'accountId', label: 'Quotes' },
    { module: 'SALES_ORDER', field: 'accountId', label: 'Sales orders' },
    { module: 'INVOICE', field: 'accountId', label: 'Invoices' },
  ],
  fields: [
    { name: 'name', label: 'Account name', type: 'text', maxLength: 200, required: true, section: 'Account information', list: true },
    { name: 'accountType', label: 'Account type', type: 'picklist', options: ACCOUNT_TYPES, section: 'Account information', list: true },
    { name: 'industry', label: 'Industry', type: 'text', maxLength: 100, section: 'Account information', list: true },
    { name: 'phone', label: 'Phone', type: 'phone', section: 'Account information', list: true },
    { name: 'email', label: 'Email', type: 'email', section: 'Account information' },
    { name: 'website', label: 'Website', type: 'url', section: 'Account information' },
    { name: 'annualRevenue', label: 'Annual revenue', type: 'currency', section: 'Account information' },
    { name: 'employees', label: 'Employees', type: 'integer', section: 'Account information' },
    { name: 'creditLimit', label: 'Credit limit', type: 'currency', section: 'Account information' },
    owner('Account information'),
    territory('Account information'),
    { name: 'customerKind', label: 'Customer type (GST)', type: 'picklist', options: CUSTOMER_KINDS, section: 'Tax', defaultValue: 'REGULAR',
      hint: 'SEZ and overseas customers are always inter-state; zero-rated under LUT.' },
    { name: 'gstin', label: 'GSTIN', type: 'gstin', section: 'Tax', list: true },
    { name: 'pan', label: 'PAN', type: 'pan', section: 'Tax' },
    { name: 'billingStateCode', label: 'State (place of supply)', type: 'state', section: 'Tax', list: true,
      hint: 'Decides CGST+SGST or IGST on quotes and invoices.' },
    { name: 'billingAddress', label: 'Billing address', type: 'address', section: 'Address' },
    { name: 'shippingAddress', label: 'Shipping address', type: 'address', section: 'Address' },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

// ─────────────── Contacts ───────────────

const CONTACT: ModuleDef = {
  module: 'CONTACT', path: 'contacts', label: 'Contact', plural: 'Contacts', delegate: 'contact',
  titleFields: ['name'], searchFields: ['name', 'email', 'phone', 'mobile'],
  territory: true, sections: ['Contact information', 'Address', 'Description', 'System'],
  related: [
    { module: 'DEAL', field: 'contactId', label: 'Deals' },
    { module: 'QUOTE', field: 'contactId', label: 'Quotes' },
    { module: 'INVOICE', field: 'contactId', label: 'Invoices' },
  ],
  fields: [
    { name: 'salutation', label: 'Salutation', type: 'picklist', options: SALUTATIONS, section: 'Contact information' },
    { name: 'firstName', label: 'First name', type: 'text', maxLength: 100, section: 'Contact information' },
    { name: 'lastName', label: 'Last name', type: 'text', maxLength: 100, required: true, section: 'Contact information' },
    { name: 'name', label: 'Contact name', type: 'text', readOnly: true, section: 'Contact information', list: true },
    { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, section: 'Contact information', list: true },
    { name: 'title', label: 'Designation', type: 'text', maxLength: 100, section: 'Contact information' },
    { name: 'department', label: 'Department', type: 'text', maxLength: 100, section: 'Contact information' },
    { name: 'email', label: 'Email', type: 'email', section: 'Contact information', list: true },
    { name: 'phone', label: 'Phone', type: 'phone', section: 'Contact information', list: true },
    { name: 'mobile', label: 'Mobile', type: 'phone', section: 'Contact information' },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date', section: 'Contact information' },
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, section: 'Contact information' },
    owner('Contact information'),
    territory('Contact information'),
    { name: 'mailingAddress', label: 'Mailing address', type: 'address', section: 'Address' },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

// ─────────────── Deals ───────────────

const DEAL: ModuleDef = {
  module: 'DEAL', path: 'deals', label: 'Deal', plural: 'Deals', delegate: 'deal',
  titleFields: ['name'], searchFields: ['name'],
  territory: true, sections: ['Deal information', 'Description', 'System'],
  related: [
    { module: 'QUOTE', field: 'dealId', label: 'Quotes' },
    { module: 'SALES_ORDER', field: 'dealId', label: 'Sales orders' },
  ],
  features: { kanban: 'stageId' },
  fields: [
    { name: 'name', label: 'Deal name', type: 'text', maxLength: 200, required: true, section: 'Deal information', list: true },
    { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, section: 'Deal information', list: true },
    { name: 'contactId', label: 'Contact', type: 'lookup', lookup: { module: 'CONTACT', relation: 'contact' }, section: 'Deal information' },
    { name: 'amount', label: 'Amount', type: 'currency', section: 'Deal information', list: true },
    { name: 'closingDate', label: 'Closing date', type: 'date', section: 'Deal information', list: true },
    { name: 'pipelineId', label: 'Pipeline', type: 'lookup', lookup: { module: 'PIPELINE', relation: 'pipeline' }, section: 'Deal information' },
    { name: 'stageId', label: 'Stage', type: 'lookup', lookup: { module: 'PIPELINE_STAGE', relation: 'stage' }, section: 'Deal information', list: true },
    { name: 'probability', label: 'Probability (%)', type: 'integer', section: 'Deal information' },
    { name: 'dealType', label: 'Type', type: 'picklist', options: DEAL_TYPES, section: 'Deal information' },
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, section: 'Deal information' },
    { name: 'nextStep', label: 'Next step', type: 'text', maxLength: 200, section: 'Deal information' },
    owner('Deal information'),
    territory('Deal information'),
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

// ─────────────── Products ───────────────

const PRODUCT: ModuleDef = {
  module: 'PRODUCT', path: 'products', label: 'Product', plural: 'Products', delegate: 'product',
  titleFields: ['name'], searchFields: ['name', 'code', 'hsnSac'],
  territory: true, sections: ['Product information', 'Pricing and tax', 'Description', 'System'],
  fields: [
    { name: 'name', label: 'Product name', type: 'text', maxLength: 200, required: true, section: 'Product information', list: true },
    { name: 'code', label: 'Product code', type: 'text', maxLength: 50, section: 'Product information', list: true },
    { name: 'productType', label: 'Type', type: 'picklist', options: PRODUCT_TYPES, section: 'Product information', list: true, defaultValue: 'SERVICE',
      hint: 'Goods follow the shipping state for place of supply.' },
    { name: 'vendorName', label: 'Vendor', type: 'text', maxLength: 100, section: 'Product information' },
    { name: 'isActive', label: 'Active', type: 'boolean', section: 'Product information', defaultValue: true },
    owner('Product information'),
    territory('Product information'),
    { name: 'unitPrice', label: 'Unit price', type: 'currency', required: true, section: 'Pricing and tax', list: true },
    { name: 'unit', label: 'Unit', type: 'text', maxLength: 20, section: 'Pricing and tax' },
    { name: 'hsnSac', label: 'HSN / SAC', type: 'text', maxLength: 8, section: 'Pricing and tax', list: true },
    { name: 'taxRate', label: 'GST rate (%)', type: 'percent', section: 'Pricing and tax', list: true, defaultValue: '18' },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

// ─────────────── Quotes, sales orders, invoices ───────────────

const docParty = (section: string): FieldDef[] => [
  { name: 'entityId', label: 'Issuing GSTIN', type: 'lookup', lookup: { module: 'ISSUING_ENTITY', relation: 'entity' }, required: true, section },
  { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, required: true, section, list: true },
  { name: 'contactId', label: 'Contact', type: 'lookup', lookup: { module: 'CONTACT', relation: 'contact' }, section },
];
const docTax: FieldDef[] = [
  { name: 'customerGstin', label: 'Customer GSTIN', type: 'gstin', section: 'Tax and addresses', hint: 'Copied from the account when left empty.' },
  { name: 'billingStateCode', label: 'Billing state', type: 'state', section: 'Tax and addresses' },
  { name: 'shippingStateCode', label: 'Shipping state', type: 'state', section: 'Tax and addresses' },
  { name: 'placeOfSupply', label: 'Place of supply', type: 'state', readOnly: true, section: 'Tax and addresses' },
  { name: 'taxMode', label: 'Tax mode', type: 'text', readOnly: true, section: 'Tax and addresses' },
  { name: 'supplyType', label: 'Supply type', type: 'text', readOnly: true, section: 'Tax and addresses' },
  { name: 'billingAddress', label: 'Billing address', type: 'address', section: 'Tax and addresses' },
  { name: 'shippingAddress', label: 'Shipping address', type: 'address', section: 'Tax and addresses' },
];
const docTotals: FieldDef[] = [
  { name: 'subTotal', label: 'Sub total', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'discountTotal', label: 'Discount', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'taxableTotal', label: 'Taxable value', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'cgstTotal', label: 'CGST', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'sgstTotal', label: 'SGST', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'igstTotal', label: 'IGST', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'taxTotal', label: 'Total tax', type: 'currency', readOnly: true, section: 'Totals' },
  { name: 'grandTotal', label: 'Grand total', type: 'currency', readOnly: true, section: 'Totals', list: true },
];
const docTerms: FieldDef[] = [
  { name: 'terms', label: 'Terms and conditions', type: 'textarea', section: 'Terms' },
  { name: 'notes', label: 'Notes', type: 'textarea', section: 'Terms' },
];
const DOC_SECTIONS = ['Details', 'Tax and addresses', 'Totals', 'Terms', 'System'] as const;

export const LineInput = z.object({
  id: zUuid.optional(),
  productId: zUuid.nullable().optional(),
  description: z.string().trim().min(1, 'Description is required').max(2000),
  hsnSac: z.string().trim().regex(/^\d{4,8}$/, 'HSN/SAC has 4 to 8 digits').nullable().optional(),
  isService: z.boolean().default(true),
  quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity with up to 3 decimals'))
    .refine((v) => Number(v) > 0, 'Quantity must be more than 0'),
  unit: z.string().trim().max(20).nullable().optional(),
  unitPrice: z.preprocess((v) => (typeof v === 'number' ? v.toFixed(2) : v), zAmount).refine((v) => !v.startsWith('-'), 'Price cannot be negative'),
  discountPercent: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,3}(\.\d{1,2})?$/)).refine((v) => Number(v) <= 100, 'At most 100').default('0'),
  taxRate: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Use a GST rate like 18')),
}).strict();
export type LineInput = z.infer<typeof LineInput>;

const lines = { lines: z.array(LineInput).max(200).optional() };

const QUOTE: ModuleDef = {
  module: 'QUOTE', path: 'quotes', label: 'Quote', plural: 'Quotes', delegate: 'quote',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number'],
  territory: true, sections: DOC_SECTIONS, extraInput: lines,
  related: [
    { module: 'SALES_ORDER', field: 'quoteId', label: 'Sales orders' },
    { module: 'INVOICE', field: 'quoteId', label: 'Invoices' },
  ],
  features: { lines: true, actions: ['convertToSalesOrder', 'convertToInvoice'] },
  fields: [
    { name: 'number', label: 'Quote number', type: 'text', readOnly: true, section: 'Details', list: true },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: QUOTE_STATUSES, section: 'Details', list: true, defaultValue: 'Draft' },
    ...docParty('Details'),
    { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section: 'Details' },
    { name: 'quoteDate', label: 'Quote date', type: 'date', required: true, section: 'Details', list: true },
    { name: 'validUntil', label: 'Valid until', type: 'date', section: 'Details' },
    owner('Details'),
    territory('Details'),
    ...docTax, ...docTotals, ...docTerms, ...SYSTEM,
  ],
};

const SALES_ORDER: ModuleDef = {
  module: 'SALES_ORDER', path: 'sales-orders', label: 'Sales order', plural: 'Sales orders', delegate: 'salesOrder',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number', 'customerPoNumber'],
  territory: true, sections: DOC_SECTIONS, extraInput: lines,
  related: [{ module: 'INVOICE', field: 'salesOrderId', label: 'Invoices' }],
  features: { lines: true, actions: ['convertToInvoice'] },
  fields: [
    { name: 'number', label: 'Order number', type: 'text', readOnly: true, section: 'Details', list: true },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: ORDER_STATUSES, section: 'Details', list: true, defaultValue: 'Draft' },
    ...docParty('Details'),
    { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section: 'Details' },
    { name: 'quoteId', label: 'Quote', type: 'lookup', lookup: { module: 'QUOTE', relation: 'quote' }, section: 'Details' },
    { name: 'customerPoNumber', label: 'Customer PO number', type: 'text', maxLength: 50, section: 'Details' },
    { name: 'orderDate', label: 'Order date', type: 'date', required: true, section: 'Details', list: true },
    { name: 'expectedDelivery', label: 'Expected delivery', type: 'date', section: 'Details' },
    owner('Details'),
    territory('Details'),
    ...docTax, ...docTotals, ...docTerms, ...SYSTEM,
  ],
};

const INVOICE: ModuleDef = {
  module: 'INVOICE', path: 'invoices', label: 'Invoice', plural: 'Invoices', delegate: 'invoice',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number'],
  territory: true, sections: DOC_SECTIONS, extraInput: lines,
  features: { lines: true, actions: ['issue'] },
  fields: [
    { name: 'number', label: 'Invoice number', type: 'text', readOnly: true, section: 'Details', list: true,
      hint: 'Allocated when the invoice is issued.' },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: INVOICE_STATUSES, readOnly: true, section: 'Details', list: true },
    ...docParty('Details'),
    { name: 'quoteId', label: 'Quote', type: 'lookup', lookup: { module: 'QUOTE', relation: 'quote' }, section: 'Details' },
    { name: 'salesOrderId', label: 'Sales order', type: 'lookup', lookup: { module: 'SALES_ORDER', relation: 'salesOrder' }, section: 'Details' },
    { name: 'invoiceDate', label: 'Invoice date', type: 'date', required: true, section: 'Details', list: true },
    { name: 'dueDate', label: 'Due date', type: 'date', section: 'Details', list: true },
    { name: 'issuedAt', label: 'Issued', type: 'datetime', readOnly: true, section: 'Details' },
    { name: 'amountPaid', label: 'Amount paid', type: 'currency', readOnly: true, section: 'Totals' },
    owner('Details'),
    territory('Details'),
    ...docTax, ...docTotals, ...docTerms, ...SYSTEM,
  ],
};

/** Sidebar order. */
export const MODULE_DEFS: ModuleDef[] = [LEAD, CONTACT, ACCOUNT, DEAL, PRODUCT, QUOTE, SALES_ORDER, INVOICE];

const NUMERIC = ['integer', 'currency', 'percent', 'quantity'];

/** Register every module with the record engine, custom fields and lookups. Safe to call more than once. */
export function registerModules(): void {
  if (allModuleDefs().length) return;
  for (const def of MODULE_DEFS) {
    registerModule(def);
    const model = def.delegate;
    RECORD_MODULES[def.module] = {
      count: (tx, where) => (tx as unknown as Record<string, { count(a: unknown): Promise<number> }>)[model]!.count({ where }),
      standardFields: ['id', 'customFields', 'version', 'deletedAt', 'deletedBy', 'createdBy', ...def.fields.map((f) => f.name)],
      numericFields: def.fields.filter((f) => NUMERIC.includes(f.type)).map((f) => f.name),
      softDelete: true,
    };
    LOOKUP_TARGETS[def.module] = async (tx, id) =>
      (await (tx as unknown as Record<string, { count(a: unknown): Promise<number> }>)[model]!.count({ where: { id, deletedAt: null } })) > 0;
  }
}
registerModules();
