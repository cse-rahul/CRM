import { z } from 'zod';
import { RECORD_MODULES, LOOKUP_TARGETS } from '../core/custom-fields/registry';
import type { FieldDef } from '../core/records/fields';
import { allModuleDefs, registerModule, type ModuleDef } from '../core/records/module-def';
import { zAmount, zUuid } from '../core/validation/zod';
import { BILLING_TERMS, FREQUENCY_MONTHS, PRICE_FIELDS } from './licences/schedule';

/** A unit that is only a number, such as "1": units are names (Nos, Users), the quantity carries the number. */
export const NUMERIC_UNIT = /^\s*[\d.,]+\s*$/;
const zLocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');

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
/** What a product is; decides GST supply type, billing and stock. */
export const PRODUCT_CATEGORIES = ['Hardware', 'Software', 'AMC', 'Services'] as const;
export const RECURRING_CATEGORIES: readonly string[] = ['Software', 'AMC'];
/** Whose licences a Software product, deal or document is (the organisation can add its own). Only Microsoft's need a tenant. */
export const LICENCE_PUBLISHERS = ['Microsoft', 'Adobe', 'Autodesk', 'Other'] as const;
const licencePublisher = (section: string, extra: Partial<FieldDef> = {}): FieldDef => ({
  name: 'licencePublisher', label: 'Licence publisher', type: 'picklist', options: LICENCE_PUBLISHERS,
  editableOptions: { set: 'licencePublisher', keep: ['Microsoft'] }, section,
  visibleWhen: { field: 'category', in: ['Software'] },
  hint: 'Microsoft licences need the customer\'s Microsoft tenant and, once provisioned, Microsoft\'s subscription id.', ...extra,
});
export const QUOTE_STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'] as const;
export const ORDER_STATUSES = ['Draft', 'Confirmed', 'Delivered', 'Cancelled'] as const;
/** Tax invoices: Draft, Issued, Paid, Cancelled. Proformas: Draft, Sent (numbered), Converted (to a tax invoice), Cancelled. */
export const INVOICE_STATUSES = ['Draft', 'Issued', 'Paid', 'Sent', 'Converted', 'Cancelled'] as const;
export const INVOICE_TYPES = ['Tax invoice', 'Proforma'] as const;
export const DEAL_KINDS = ['NEW', 'UPSELL', 'CROSS_SELL', 'RENEWAL'] as const;
export const SUBSCRIPTION_ACTIONS = ['ADD_SEATS', 'RENEWAL'] as const;
/** What an invoice line covers the customer for, and from when to when (entered by hand; editable after issue). */
export const COVERAGE_TYPES = ['Warranty', 'AMC', 'Subscription', 'Support'] as const;
export const ORDER_TYPES = ['New', 'Add-on', 'Renewal'] as const;
export const BILLING_TYPES = ['One-time', 'Recurring'] as const;
export const BILLING_FREQUENCIES = ['Monthly', 'Quarterly', 'Half-yearly', 'Yearly'] as const;
export const REDUCTION_POLICIES = ['ANYTIME_WITH_CREDIT', 'WINDOW_THEN_RENEWAL', 'RENEWAL_ONLY'] as const;
export const PO_STATUSES = ['Draft', 'Issued', 'Partially received', 'Received', 'Cancelled'] as const;
export const ASSET_STATUSES = ['In stock', 'Delivered', 'Returned', 'Damaged'] as const;
export const TASK_STATUSES = ['Not Started', 'In Progress', 'Waiting for input', 'Deferred', 'Completed'] as const;
export const TASK_PRIORITIES = ['Highest', 'High', 'Normal', 'Low', 'Lowest'] as const;
export const MEETING_STATUSES = ['Planned', 'Held', 'Cancelled'] as const;
/** Whose address a sales document is billed or shipped to. */
export const ADDRESS_PARTIES = ['Account', 'End customer'] as const;
export const MEETING_TYPES = ['Meeting', 'Field visit', 'Online'] as const;
/** Where an online meeting is held (the organisation can add its own). */
export const ONLINE_PLATFORMS = ['Microsoft Teams', 'Zoom', 'Google Meet', 'Other'] as const;
/** Fields that belong to one kind of meeting only: shown for it, and cleared when the meeting becomes another kind. */
export const MEETING_TYPE_FIELDS: Record<string, readonly (typeof MEETING_TYPES)[number][]> = {
  location: ['Meeting', 'Field visit'],
  onlinePlatform: ['Online'], meetingLink: ['Online'],
  visitPurpose: ['Field visit', 'Online'], outcome: ['Field visit', 'Online'], nextAction: ['Field visit', 'Online'], followUpDate: ['Field visit', 'Online'],
};
const forTypes = (name: string) => ({ visibleWhen: { field: 'meetingType', in: MEETING_TYPE_FIELDS[name]! } });
/** Why a salesperson meets a customer (the organisation can add its own). */
export const VISIT_PURPOSES = [
  'Demo / POC', 'General Meeting', 'Future Requirement', 'Payment Follow-up', 'Contract Renewal Discussion', 'Training / User Adoption',
  'Product Demo / Presentation', 'Customer Support / Issue Resolution', 'Sales Negotiation / Deal Closure',
] as const;
export const PARTICIPANT_KINDS = ['USER', 'CONTACT', 'LEAD'] as const;
export const CALL_TYPES = ['Outbound', 'Inbound', 'Missed'] as const;
export const CALL_STATUSES = ['Scheduled', 'Completed', 'Cancelled'] as const;
export const CALL_PURPOSES = ['Prospecting', 'Follow-up', 'Demo', 'Negotiation', 'Support', 'Payment', 'Other'] as const;
export const CALL_RESULTS = ['Interested', 'Not interested', 'Call back later', 'No answer', 'Busy', 'Wrong number', 'Requested more information'] as const;
/** How long before the start a meeting or call reminds (minutes); 'None' for no reminder. */
export const REMINDER_OFFSETS: Record<string, number | null> = {
  None: null, 'At start': 0, '5 minutes before': 5, '15 minutes before': 15, '30 minutes before': 30, '1 hour before': 60, '1 day before': 1440,
};
export const REPEATS = ['Never', 'Daily', 'Weekly', 'Monthly', 'Yearly'] as const;
const REPEATING = REPEATS.filter((x) => x !== 'Never');

/** Reminder and repeat fields of tasks, meetings and calls. A task reminds at a date and time; the others before they start. */
const reminderRepeat = (kind: 'at' | 'before'): FieldDef[] => [
  kind === 'at'
    ? { name: 'reminderAt', label: 'Remind me at', type: 'datetime', section: 'Reminder and repeat', hint: 'You get a notification in the app and an email.' }
    : { name: 'reminder', label: 'Reminder', type: 'picklist', options: Object.keys(REMINDER_OFFSETS), section: 'Reminder and repeat', defaultValue: 'None',
        hint: 'The host and invited users get a notification in the app and an email.' },
  { name: 'repeat', label: 'Repeat', type: 'picklist', options: REPEATS, section: 'Reminder and repeat', defaultValue: 'Never',
    hint: kind === 'at' ? 'The next task is made when this one is completed or its due date passes.' : 'The next one is made when this one starts.' },
  { name: 'repeatUntil', label: 'Repeat until', type: 'date', section: 'Reminder and repeat', visibleWhen: { field: 'repeat', in: REPEATING } },
];

const owner = (section: string): FieldDef => ({
  name: 'ownerId', label: 'Owner', type: 'lookup', lookup: { module: 'USER', relation: 'owner' }, section, list: true,
});
const territory = (section: string): FieldDef => ({
  name: 'territoryId', label: 'Territory', type: 'lookup', lookup: { module: 'TERRITORY', relation: 'territory' }, section,
});
const SYSTEM: FieldDef[] = [
  // Numbered by the database when the record is made (prefix per module in Settings → Record IDs); never changes.
  { name: 'recordNo', label: 'Record ID', type: 'text', readOnly: true, section: 'System', list: true,
    hint: 'Given automatically when the record is created and never changes. Use it to find, import and update the record.' },
  { name: 'createdAt', label: 'Created', type: 'datetime', readOnly: true, section: 'System' },
  { name: 'updatedAt', label: 'Modified', type: 'datetime', readOnly: true, section: 'System' },
];

// ─────────────── Leads ───────────────

const LEAD: ModuleDef = {
  module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads', delegate: 'lead',
  titleFields: ['name'], searchFields: ['name', 'company', 'email', 'phone', 'mobile'],
  territory: true, sections: ['Lead information', 'Address', 'Description', 'Conversion', 'System'],
  related: [],
  features: { kanban: 'leadStatus', actions: ['convert'], activities: 'leadId' },
  fields: [
    { name: 'salutation', label: 'Salutation', type: 'picklist', options: SALUTATIONS, editableOptions: { set: 'salutation' }, section: 'Lead information' },
    { name: 'firstName', label: 'First name', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'lastName', label: 'Last name', type: 'text', maxLength: 100, required: true, section: 'Lead information' },
    { name: 'name', label: 'Lead name', type: 'text', readOnly: true, section: 'Lead information', list: true },
    { name: 'company', label: 'Company', type: 'text', maxLength: 200, section: 'Lead information', list: true },
    { name: 'title', label: 'Designation', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'email', label: 'Email', type: 'email', section: 'Lead information', list: true },
    { name: 'phone', label: 'Phone', type: 'phone', section: 'Lead information', list: true },
    { name: 'mobile', label: 'Mobile', type: 'phone', section: 'Lead information' },
    { name: 'website', label: 'Website', type: 'url', section: 'Lead information' },
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, editableOptions: { set: 'leadSource' }, section: 'Lead information', list: true },
    { name: 'leadStatus', label: 'Lead status', type: 'picklist', options: LEAD_STATUSES, editableOptions: { keep: ['New', 'Converted'] }, section: 'Lead information', list: true, defaultValue: 'New' },
    { name: 'industry', label: 'Industry', type: 'text', maxLength: 100, section: 'Lead information' },
    { name: 'annualRevenue', label: 'Annual revenue', type: 'currency', section: 'Lead information' },
    { name: 'employees', label: 'No. of employees', type: 'integer', section: 'Lead information' },
    { name: 'rating', label: 'Rating', type: 'picklist', options: RATINGS, editableOptions: {}, section: 'Lead information' },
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
  features: { activities: 'accountId' },
  related: [
    { module: 'CONTACT', field: 'accountId', label: 'Contacts' },
    { module: 'DEAL', field: 'accountId', label: 'Deals' },
    { module: 'QUOTE', field: 'accountId', label: 'Quotes' },
    { module: 'SALES_ORDER', field: 'accountId', label: 'Sales orders' },
    { module: 'INVOICE', field: 'accountId', label: 'Proforma invoices' },
    { module: 'ASSET', field: 'accountId', label: 'Serial numbers' },
  ],
  fields: [
    { name: 'name', label: 'Account name', type: 'text', maxLength: 200, required: true, section: 'Account information', list: true },
    { name: 'accountType', label: 'Account type', type: 'picklist', options: ACCOUNT_TYPES, editableOptions: {}, section: 'Account information', list: true },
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
  features: { activities: 'contactId' },
  related: [
    { module: 'DEAL', field: 'contactId', label: 'Deals' },
    { module: 'QUOTE', field: 'contactId', label: 'Quotes' },
    { module: 'INVOICE', field: 'contactId', label: 'Proforma invoices' },
  ],
  fields: [
    { name: 'salutation', label: 'Salutation', type: 'picklist', options: SALUTATIONS, editableOptions: { set: 'salutation' }, section: 'Contact information' },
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
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, editableOptions: { set: 'leadSource' }, section: 'Contact information' },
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
    { module: 'INVOICE', field: 'dealId', label: 'Proforma invoices' },
    { module: 'DEAL', field: 'parentDealId', label: 'Upsell, cross-sell and renewal deals' },
  ],
  features: { kanban: 'stageId', activities: 'dealId' },
  fields: [
    { name: 'name', label: 'Deal name', type: 'text', maxLength: 200, required: true, section: 'Deal information', list: true },
    { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, section: 'Deal information', list: true },
    { name: 'contactId', label: 'Contact', type: 'lookup', lookup: { module: 'CONTACT', relation: 'contact' }, section: 'Deal information' },
    { name: 'category', label: 'Category', type: 'picklist', options: PRODUCT_CATEGORIES, section: 'Deal information', list: true,
      hint: 'What the deal sells; its quotes start with this category.' },
    licencePublisher('Deal information'),
    ...endCustomer('Deal information'),
    { name: 'amount', label: 'Amount', type: 'currency', section: 'Deal information', list: true },
    { name: 'closingDate', label: 'Closing date', type: 'date', section: 'Deal information', list: true },
    { name: 'pipelineId', label: 'Pipeline', type: 'lookup', lookup: { module: 'PIPELINE', relation: 'pipeline' }, section: 'Deal information' },
    { name: 'stageId', label: 'Stage', type: 'lookup', lookup: { module: 'PIPELINE_STAGE', relation: 'stage' }, section: 'Deal information', list: true },
    { name: 'probability', label: 'Probability (%)', type: 'integer', section: 'Deal information' },
    { name: 'dealType', label: 'Type', type: 'picklist', options: DEAL_TYPES, editableOptions: { keep: ['Existing Business', 'Renewal', 'Upsell'] }, section: 'Deal information' },
    { name: 'kind', label: 'Deal kind', type: 'picklist', options: DEAL_KINDS, readOnly: true, section: 'Deal information', list: true,
      hint: 'NEW for a first sale; UPSELL, CROSS_SELL and RENEWAL deals are created from a won deal.' },
    { name: 'parentDealId', label: 'Parent deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'parentDeal' }, readOnly: true, section: 'Deal information' },
    { name: 'leadSource', label: 'Lead source', type: 'picklist', options: LEAD_SOURCES, editableOptions: { set: 'leadSource' }, section: 'Deal information' },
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
  territory: true, sections: ['Product information', 'Price book', 'Pricing and tax', 'Inventory', 'Description', 'System'],
  related: [
    { module: 'ASSET', field: 'productId', label: 'Serial numbers' },
  ],
  features: { actions: ['adjustStock'] },
  fields: [
    { name: 'name', label: 'Product name', type: 'text', maxLength: 200, required: true, section: 'Product information', list: true },
    { name: 'code', label: 'Product code', type: 'text', maxLength: 50, section: 'Product information', list: true },
    { name: 'category', label: 'Category', type: 'picklist', options: PRODUCT_CATEGORIES, section: 'Product information', list: true, defaultValue: 'Hardware',
      hint: 'Hardware is stocked goods. Software and AMC are billed monthly or annually. Services are billed once.' },
    { name: 'productType', label: 'GST supply', type: 'picklist', options: PRODUCT_TYPES, readOnly: true, section: 'Product information',
      hint: 'Goods for hardware, service for the rest. Goods follow the shipping state for place of supply.' },
    { name: 'vendorName', label: 'Manufacturer / brand', type: 'text', maxLength: 100, section: 'Product information' },
    licencePublisher('Product information', { list: true, hint: 'Microsoft licences ask for the customer\'s tenant and Microsoft\'s subscription id; other publishers for a licence key or contract id.' }),
    { name: 'preferredVendorId', label: 'Preferred vendor', type: 'lookup', lookup: { module: 'VENDOR', relation: 'preferredVendor' }, section: 'Product information',
      hint: 'Used when a purchase order is raised from a sales order.' },
    { name: 'isActive', label: 'Active', type: 'boolean', section: 'Product information', defaultValue: true },
    owner('Product information'),
    territory('Product information'),
    { name: 'unitPrice', label: 'Unit price', type: 'currency', section: 'Pricing and tax', list: true,
      visibleWhen: { field: 'category', in: ['Hardware', 'Services'] } },
    { name: 'billingFrequency', label: 'Default billing term', type: 'picklist', options: BILLING_TERMS, section: 'Price book', defaultValue: 'Annual',
      visibleWhen: { field: 'category', in: RECURRING_CATEGORIES }, hint: 'Picked first on quote and order lines; any term with a price can be chosen per line.' },
    ...BILLING_TERMS.map((term): FieldDef => ({
      name: PRICE_FIELDS[term], label: `${term} (per user per month)`, type: 'currency', section: 'Price book',
      visibleWhen: { field: 'category', in: RECURRING_CATEGORIES },
      hint: term === 'Monthly' ? 'A line on this term is priced at this rate for one month.'
        : `A line on this term is priced at this rate × ${FREQUENCY_MONTHS[term]} months. Leave empty if you do not sell this term.`,
    })),
    { name: 'termMonths', label: 'Subscription term (months)', type: 'integer', section: 'Price book', defaultValue: 12,
      visibleWhen: { field: 'category', in: RECURRING_CATEGORIES }, hint: 'How long a new subscription runs, e.g. 12 or 36. Add-ons end on the same date.' },
    { name: 'warrantyMonths', label: 'Warranty (months)', type: 'integer', max: 120, section: 'Product information',
      visibleWhen: { field: 'category', in: ['Hardware'] }, hint: 'Suggests the warranty end date on invoice lines; the start date is entered on the invoice (delivery or invoice date).' },
    { name: 'unit', label: 'Unit', type: 'text', maxLength: 20, section: 'Pricing and tax', hint: 'A name such as Nos, Users or Licences, shown after the quantity. Not a number.' },
    { name: 'hsnSac', label: 'HSN / SAC', type: 'text', maxLength: 8, section: 'Pricing and tax', list: true },
    { name: 'taxRate', label: 'GST rate (%)', type: 'percent', section: 'Pricing and tax', list: true, defaultValue: '18' },
    { name: 'purchasePrice', label: 'Purchase price', type: 'currency', section: 'Pricing and tax' },
    { name: 'billingType', label: 'Billing', type: 'picklist', options: BILLING_TYPES, readOnly: true, section: 'Pricing and tax', list: true },
    { name: 'trackInventory', label: 'Track stock', type: 'boolean', section: 'Inventory', defaultValue: true,
      visibleWhen: { field: 'category', in: ['Hardware'] }, hint: 'Stock changes with goods receipts, deliveries and adjustments.' },
    { name: 'trackSerial', label: 'Track serial numbers', type: 'boolean', section: 'Inventory', defaultValue: false,
      visibleWhen: { field: 'category', in: ['Hardware'] }, hint: 'Every unit received or delivered needs a serial number.' },
    { name: 'stockOnHand', label: 'Stock on hand', type: 'quantity', readOnly: true, section: 'Inventory', list: true,
      visibleWhen: { field: 'category', in: ['Hardware'] } },
    { name: 'reorderLevel', label: 'Reorder level', type: 'quantity', section: 'Inventory',
      visibleWhen: { field: 'category', in: ['Hardware'] } },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

// ─────────────── Quotes, sales orders, invoices ───────────────

/** What a quote, order or invoice sells; licences and AMC share one subscription period across their lines. */
const docCategory = (section: string): FieldDef[] => [
  { name: 'category', label: 'Category', type: 'picklist', options: PRODUCT_CATEGORIES, section, list: true, defaultValue: 'Hardware',
    hint: 'Software is for licences and subscriptions. Software and AMC ask for the subscription dates.' },
  licencePublisher(section),
  { name: 'subscriptionStart', label: 'Subscription start', type: 'date', section,
    visibleWhen: { field: 'category', in: RECURRING_CATEGORIES }, hint: 'Every licence and AMC line starts here. Defaults to the document date.' },
  { name: 'subscriptionEnd', label: 'Subscription end', type: 'date', section,
    visibleWhen: { field: 'category', in: RECURRING_CATEGORIES }, hint: 'Every licence and AMC line ends here; add-ons later end on the same date. Defaults to one year.' },
];

/** Who a deal or document is for when billed to another account, and the cloud tenant its licences go on. */
function endCustomer(section: string): FieldDef[] {
  return [
  { name: 'endCustomerId', label: 'End customer', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'endCustomer' }, section,
    hint: 'When billed to a partner, parent or sister company: the company the goods or licences are for.' },
  { name: 'cloudTenantId', label: 'Microsoft tenant', type: 'lookup', lookup: { module: 'CLOUD_TENANT', relation: 'cloudTenant' }, section,
    visibleWhen: { field: 'licencePublisher', in: ['Microsoft'] },
    hint: "The tenant (domain) Microsoft licences are sold on: one of the end customer's tenants, else the account's." },
  ];
}

const docParty = (section: string): FieldDef[] => [
  { name: 'entityId', label: 'Issuing GSTIN', type: 'lookup', lookup: { module: 'ISSUING_ENTITY', relation: 'entity' }, required: true, section },
  { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, required: true, section, list: true },
  { name: 'contactId', label: 'Contact', type: 'lookup', lookup: { module: 'CONTACT', relation: 'contact' }, section },
  ...endCustomer(section),
];
const docTax: FieldDef[] = [
  { name: 'customerGstin', label: 'Customer GSTIN', type: 'gstin', section: 'Tax and addresses', hint: 'Copied from the account when left empty.' },
  { name: 'billingStateCode', label: 'Billing state', type: 'state', section: 'Tax and addresses' },
  { name: 'shippingStateCode', label: 'Shipping state', type: 'state', section: 'Tax and addresses' },
  { name: 'placeOfSupply', label: 'Place of supply', type: 'state', readOnly: true, section: 'Tax and addresses' },
  { name: 'taxMode', label: 'Tax mode', type: 'text', readOnly: true, section: 'Tax and addresses' },
  { name: 'supplyType', label: 'Supply type', type: 'text', readOnly: true, section: 'Tax and addresses' },
  { name: 'billTo', label: 'Bill to', type: 'picklist', options: ADDRESS_PARTIES, section: 'Tax and addresses', defaultValue: 'Account',
    hint: "Whose name and address the document is billed to. The end customer's fills its address, GSTIN and state." },
  { name: 'billingAddress', label: 'Billing address', type: 'address', section: 'Tax and addresses' },
  { name: 'shipTo', label: 'Ship to', type: 'picklist', options: ADDRESS_PARTIES, section: 'Tax and addresses', defaultValue: 'Account' },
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

/**
 * What a licence-change line was priced on, frozen when the line is created so later changes to the subscription
 * never alter an old quote, order, invoice or PDF.
 */
export const LineSnapshot = z.object({
  kind: z.enum(['ADD_SEATS', 'CO_TERM', 'RENEWAL']),
  billingCycle: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL']),
  /** Full price per user per cycle. */
  listPrice: zAmount,
  /** Price per user for the days billed (ADD_SEATS, CO_TERM); the list price for renewals. */
  unitPrice: zAmount,
  effectiveDate: zLocalDate,
  periodStart: zLocalDate,
  periodEnd: zLocalDate,
  /** Subscription end date the line runs to. */
  endDate: zLocalDate,
  remainingDays: z.number().int().min(1).max(366).optional(),
  cycleDays: z.number().int().min(28).max(366).optional(),
  seatsBefore: z.number().int().min(0).optional(),
  /** Where the list price came from: the customer's contracted rate on the subscription, or the price book. */
  priceSource: z.enum(['CONTRACT', 'PRICE_BOOK']).optional(),
}).strict();
export type LineSnapshot = z.infer<typeof LineSnapshot>;

export const LineInput = z.object({
  id: zUuid.optional(),
  productId: zUuid.nullable().optional(),
  description: z.string().trim().min(1, 'Description is required').max(2000),
  hsnSac: z.string().trim().regex(/^\d{4,8}$/, 'HSN/SAC has 4 to 8 digits').nullable().optional(),
  isService: z.boolean().default(true),
  quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Use a quantity with up to 3 decimals'))
    .refine((v) => Number(v) > 0, 'Quantity must be more than 0'),
  /** A unit name; a bare number (an old product's "1") is dropped rather than shown after the quantity. */
  unit: z.preprocess((v) => (typeof v === 'string' && NUMERIC_UNIT.test(v) ? null : v), z.string().trim().max(20).nullable().optional()),
  unitPrice: z.preprocess((v) => (typeof v === 'number' ? v.toFixed(2) : v), zAmount).refine((v) => !v.startsWith('-'), 'Price cannot be negative'),
  discountPercent: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,3}(\.\d{1,2})?$/)).refine((v) => Number(v) <= 100, 'At most 100').default('0'),
  taxRate: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Use a GST rate like 18')),
  /** Add-on lines: the original sales order line whose licences this adds to. Same price and end date, billed pro rata. */
  parentLineId: zUuid.nullable().optional(),
  /** Recurring lines: Monthly or Annual (defaults to the product's default term). */
  billingTerm: z.enum(BILLING_TERMS).nullable().optional(),
  /** First service day of a recurring line (defaults to the document date). */
  serviceStart: zLocalDate.nullable().optional(),
  /** New licences: last day of the term (defaults to start + the product's term). */
  termEnd: zLocalDate.nullable().optional(),
  /** Licence changes: the customer subscription this line adds users to (ADD_SEATS) or renews (RENEWAL). */
  subscriptionId: zUuid.nullable().optional(),
  subscriptionAction: z.enum(SUBSCRIPTION_ACTIONS).nullable().optional(),
  /** Frozen pricing facts, copied from the line this one was converted from. */
  snapshot: LineSnapshot.nullable().optional(),
  /** Invoice lines: the sales order line this line bills. */
  orderLineId: zUuid.nullable().optional(),
  /** Purchase order lines: the line of the order's sales order this line buys for. */
  salesOrderLineId: zUuid.nullable().optional(),
  /** Invoice lines: what the line covers (warranty, AMC, subscription, support) and from when to when. */
  coverageType: z.enum(COVERAGE_TYPES).nullable().optional(),
  coverageStart: zLocalDate.nullable().optional(),
  coverageEnd: zLocalDate.nullable().optional(),
}).strict();
export type LineInput = z.infer<typeof LineInput>;

const lines = { lines: z.array(LineInput).max(200).optional() };

const QUOTE: ModuleDef = {
  module: 'QUOTE', path: 'quotes', label: 'Quote', plural: 'Quotes', delegate: 'quote',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number'],
  territory: true, sections: DOC_SECTIONS, extraInput: lines,
  related: [
    { module: 'SALES_ORDER', field: 'quoteId', label: 'Sales orders' },
    { module: 'INVOICE', field: 'quoteId', label: 'Proforma invoices' },
  ],
  features: { lines: true, kanban: 'status', actions: ['convertToSalesOrder', 'convertToInvoice'], activities: 'quoteId' },
  fields: [
    { name: 'number', label: 'Quote number', type: 'text', readOnly: true, section: 'Details', list: true },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: QUOTE_STATUSES, section: 'Details', list: true, defaultValue: 'Draft' },
    ...docCategory('Details'),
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
  related: [
    { module: 'INVOICE', field: 'salesOrderId', label: 'Proforma invoices' },
    { module: 'SALES_ORDER', field: 'parentOrderId', label: 'Add-on orders' },
    { module: 'PURCHASE_ORDER', field: 'salesOrderId', label: 'Purchase orders' },
    { module: 'ASSET', field: 'salesOrderId', label: 'Serial numbers' },
  ],
  features: { lines: true, kanban: 'status', actions: ['convertToInvoice', 'addLicences', 'createPurchaseOrder', 'deliver'], activities: 'salesOrderId' },
  fields: [
    { name: 'number', label: 'Order number', type: 'text', readOnly: true, section: 'Details', list: true },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: ORDER_STATUSES, section: 'Details', list: true, defaultValue: 'Draft' },
    ...docCategory('Details'),
    ...docParty('Details'),
    { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section: 'Details' },
    { name: 'quoteId', label: 'Quote', type: 'lookup', lookup: { module: 'QUOTE', relation: 'quote' }, section: 'Details' },
    { name: 'customerPoNumber', label: 'Customer PO number', type: 'text', maxLength: 50, section: 'Details' },
    { name: 'orderType', label: 'Order type', type: 'picklist', options: ORDER_TYPES, readOnly: true, section: 'Details', list: true },
    { name: 'parentOrderId', label: 'Add-on to', type: 'lookup', lookup: { module: 'SALES_ORDER', relation: 'parentOrder' }, readOnly: true, section: 'Details' },
    { name: 'orderDate', label: 'Order date', type: 'date', required: true, section: 'Details', list: true },
    { name: 'expectedDelivery', label: 'Expected delivery', type: 'date', section: 'Details' },
    owner('Details'),
    territory('Details'),
    ...docTax, ...docTotals, ...docTerms, ...SYSTEM,
  ],
};

const INVOICE: ModuleDef = {
  module: 'INVOICE', path: 'invoices', label: 'Proforma Invoice', plural: 'Proforma Invoices', delegate: 'invoice',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number'],
  territory: true, sections: DOC_SECTIONS, extraInput: lines,
  features: { lines: true, kanban: 'status', actions: ['issue'], activities: 'invoiceId' },
  fields: [
    { name: 'number', label: 'Proforma invoice number', type: 'text', readOnly: true, section: 'Details', list: true,
      hint: 'Allocated when the proforma invoice is issued.' },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: INVOICE_STATUSES, readOnly: true, section: 'Details', list: true },
    // Every invoice the CRM makes is shown as a proforma invoice (tax invoices are made in the accounts software). The older
    // proforma-to-tax-invoice type stays in the data and shows only on records that used it.
    { name: 'invoiceType', label: 'Invoice type', type: 'picklist', options: INVOICE_TYPES, section: 'Details', defaultValue: 'Tax invoice',
      visibleWhen: { field: 'invoiceType', in: ['Proforma'] } },
    { name: 'proformaId', label: 'From proforma', type: 'lookup', lookup: { module: 'INVOICE', relation: 'proforma' }, readOnly: true, section: 'Details',
      visibleWhen: { field: 'invoiceType', in: ['Proforma'] } },
    ...docCategory('Details'),
    ...docParty('Details'),
    { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section: 'Details' },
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


// ─────────────── Vendors and purchase orders ───────────────

const VENDOR: ModuleDef = {
  module: 'VENDOR', path: 'vendors', label: 'Vendor', plural: 'Vendors', delegate: 'vendor',
  titleFields: ['name'], searchFields: ['name', 'code', 'gstin', 'email'],
  territory: false, sections: ['Vendor information', 'Tax and address', 'Description', 'System'],
  features: { activities: 'vendorId' },
  related: [
    { module: 'PURCHASE_ORDER', field: 'vendorId', label: 'Purchase orders' },
    { module: 'PRODUCT', field: 'preferredVendorId', label: 'Products' },
    { module: 'ASSET', field: 'vendorId', label: 'Serial numbers' },
  ],
  fields: [
    { name: 'name', label: 'Vendor name', type: 'text', maxLength: 200, required: true, section: 'Vendor information', list: true },
    { name: 'code', label: 'Vendor code', type: 'text', maxLength: 30, section: 'Vendor information', list: true },
    { name: 'contactPerson', label: 'Contact person', type: 'text', maxLength: 100, section: 'Vendor information', list: true },
    { name: 'email', label: 'Email', type: 'email', section: 'Vendor information', list: true },
    { name: 'phone', label: 'Phone', type: 'phone', section: 'Vendor information', list: true },
    { name: 'website', label: 'Website', type: 'url', section: 'Vendor information' },
    { name: 'paymentTermsDays', label: 'Payment terms (days)', type: 'integer', section: 'Vendor information' },
    { name: 'isActive', label: 'Active', type: 'boolean', section: 'Vendor information', defaultValue: true },
    owner('Vendor information'),
    { name: 'gstin', label: 'GSTIN', type: 'gstin', section: 'Tax and address', list: true },
    { name: 'pan', label: 'PAN', type: 'pan', section: 'Tax and address' },
    { name: 'billingStateCode', label: 'State', type: 'state', section: 'Tax and address', hint: 'Decides CGST+SGST or IGST on purchase orders.' },
    { name: 'billingAddress', label: 'Address', type: 'address', section: 'Tax and address' },
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

const PURCHASE_ORDER: ModuleDef = {
  module: 'PURCHASE_ORDER', path: 'purchase-orders', label: 'Purchase order', plural: 'Purchase orders', delegate: 'purchaseOrder',
  titleFields: ['number', 'subject'], searchFields: ['subject', 'number', 'vendorReference'],
  territory: false, sections: ['Details', 'Tax', 'Totals', 'Terms', 'System'], extraInput: lines,
  related: [{ module: 'ASSET', field: 'purchaseOrderId', label: 'Serial numbers' }],
  features: { lines: true, kanban: 'status', actions: ['receive'], activities: 'purchaseOrderId' },
  fields: [
    { name: 'number', label: 'PO number', type: 'text', readOnly: true, section: 'Details', list: true },
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Details', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: PO_STATUSES, section: 'Details', list: true, defaultValue: 'Draft',
      hint: 'Receiving goods sets Partially received and Received.' },
    { name: 'vendorId', label: 'Vendor', type: 'lookup', lookup: { module: 'VENDOR', relation: 'vendor' }, required: true, section: 'Details', list: true },
    { name: 'entityId', label: 'Bill to (our GSTIN)', type: 'lookup', lookup: { module: 'ISSUING_ENTITY', relation: 'entity' }, required: true, section: 'Details' },
    { name: 'warehouseId', label: 'Deliver to warehouse', type: 'lookup', lookup: { module: 'WAREHOUSE', relation: 'warehouse' }, section: 'Details' },
    { name: 'salesOrderId', label: 'For sales order', type: 'lookup', lookup: { module: 'SALES_ORDER', relation: 'salesOrder' }, section: 'Details' },
    { name: 'poDate', label: 'PO date', type: 'date', required: true, section: 'Details', list: true },
    { name: 'expectedDelivery', label: 'Expected delivery', type: 'date', section: 'Details', list: true },
    { name: 'vendorReference', label: 'Vendor reference', type: 'text', maxLength: 50, section: 'Details' },
    owner('Details'),
    { name: 'vendorGstin', label: 'Vendor GSTIN', type: 'gstin', section: 'Tax', hint: 'Copied from the vendor when left empty.' },
    { name: 'vendorStateCode', label: 'Vendor state', type: 'state', section: 'Tax' },
    { name: 'placeOfSupply', label: 'Place of supply', type: 'state', readOnly: true, section: 'Tax' },
    { name: 'taxMode', label: 'Tax mode', type: 'text', readOnly: true, section: 'Tax' },
    { name: 'supplyType', label: 'Supply type', type: 'text', readOnly: true, section: 'Tax' },
    ...docTotals, ...docTerms, ...SYSTEM,
  ],
};

// ─────────────── Serial numbers ───────────────

const ASSET: ModuleDef = {
  module: 'ASSET', path: 'serial-numbers', label: 'Serial number', plural: 'Serial numbers', delegate: 'asset',
  titleFields: ['serialNumber'], searchFields: ['serialNumber'],
  territory: false, sections: ['Serial number', 'Purchase', 'Customer', 'Notes', 'System'],
  fields: [
    { name: 'serialNumber', label: 'Serial number', type: 'text', maxLength: 100, required: true, section: 'Serial number', list: true },
    { name: 'productId', label: 'Product', type: 'lookup', lookup: { module: 'PRODUCT', relation: 'product' }, required: true, section: 'Serial number', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: ASSET_STATUSES, section: 'Serial number', list: true, defaultValue: 'Delivered',
      hint: 'Units in stock come from goods receipts and stock adjustments.' },
    { name: 'warehouseId', label: 'Warehouse', type: 'lookup', lookup: { module: 'WAREHOUSE', relation: 'warehouse' }, readOnly: true, section: 'Serial number', list: true },
    { name: 'warrantyEnd', label: 'Warranty until', type: 'date', section: 'Serial number', list: true },
    owner('Serial number'),
    { name: 'vendorId', label: 'Vendor', type: 'lookup', lookup: { module: 'VENDOR', relation: 'vendor' }, section: 'Purchase' },
    { name: 'purchaseOrderId', label: 'Purchase order', type: 'lookup', lookup: { module: 'PURCHASE_ORDER', relation: 'purchaseOrder' }, readOnly: true, section: 'Purchase' },
    { name: 'receivedDate', label: 'Received', type: 'date', section: 'Purchase' },
    { name: 'accountId', label: 'Customer', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, section: 'Customer', list: true },
    { name: 'salesOrderId', label: 'Sales order', type: 'lookup', lookup: { module: 'SALES_ORDER', relation: 'salesOrder' }, readOnly: true, section: 'Customer' },
    { name: 'invoiceId', label: 'Invoice', type: 'lookup', lookup: { module: 'INVOICE', relation: 'invoice' }, readOnly: true, section: 'Customer' },
    { name: 'deliveredDate', label: 'Delivered', type: 'date', section: 'Customer' },
    { name: 'notes', label: 'Notes', type: 'textarea', section: 'Notes' },
    ...SYSTEM,
  ],
};

// ─────────────── Activities: tasks and meetings ───────────────

/**
 * What a task or meeting is with (a contact or a lead: "who") and about (an account, deal or document: "what").
 * Forms show each group as one picker. Linking a deal, quote, order or invoice also links its account (ActivityHooks).
 */
const activityLinks = (section: string): FieldDef[] => [
  { name: 'contactId', label: 'Contact', type: 'lookup', lookup: { module: 'CONTACT', relation: 'contact' }, section, group: 'who', list: true },
  { name: 'leadId', label: 'Lead', type: 'lookup', lookup: { module: 'LEAD', relation: 'lead' }, section, group: 'who' },
  { name: 'accountId', label: 'Account', type: 'lookup', lookup: { module: 'ACCOUNT', relation: 'account' }, section, group: 'what', list: true },
  { name: 'dealId', label: 'Deal', type: 'lookup', lookup: { module: 'DEAL', relation: 'deal' }, section, group: 'what' },
  { name: 'quoteId', label: 'Quote', type: 'lookup', lookup: { module: 'QUOTE', relation: 'quote' }, section, group: 'what' },
  { name: 'salesOrderId', label: 'Sales order', type: 'lookup', lookup: { module: 'SALES_ORDER', relation: 'salesOrder' }, section, group: 'what' },
  { name: 'invoiceId', label: 'Invoice', type: 'lookup', lookup: { module: 'INVOICE', relation: 'invoice' }, section, group: 'what' },
  { name: 'purchaseOrderId', label: 'Purchase order', type: 'lookup', lookup: { module: 'PURCHASE_ORDER', relation: 'purchaseOrder' }, section, group: 'what' },
  { name: 'vendorId', label: 'Vendor', type: 'lookup', lookup: { module: 'VENDOR', relation: 'vendor' }, section, group: 'what' },
];

const TASK: ModuleDef = {
  module: 'TASK', path: 'tasks', label: 'Task', plural: 'Tasks', delegate: 'task',
  titleFields: ['subject'], searchFields: ['subject'], defaultSort: 'dueDate',
  territory: false, sections: ['Task information', 'Related to', 'Reminder and repeat', 'Description', 'System'],
  features: { kanban: 'status' },
  fields: [
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Task information', list: true },
    { name: 'dueDate', label: 'Due date', type: 'date', required: true, section: 'Task information', list: true },
    { name: 'status', label: 'Status', type: 'picklist', options: TASK_STATUSES, editableOptions: { keep: ['Not Started', 'Completed'] }, section: 'Task information', list: true, defaultValue: 'Not Started' },
    { name: 'priority', label: 'Priority', type: 'picklist', options: TASK_PRIORITIES, editableOptions: { keep: ['Normal'] }, section: 'Task information', list: true, defaultValue: 'Normal' },
    owner('Task information'),
    { name: 'completedAt', label: 'Completed', type: 'datetime', readOnly: true, section: 'Task information' },
    ...activityLinks('Related to'),
    ...reminderRepeat('at'),
    { name: 'description', label: 'Description', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

const MEETING: ModuleDef = {
  module: 'MEETING', path: 'meetings', label: 'Meeting', plural: 'Meetings', delegate: 'meeting',
  titleFields: ['title'], searchFields: ['title', 'location'], defaultSort: '-startsAt',
  territory: false, sections: ['Meeting information', 'Visit details', 'Related to', 'Reminder and repeat', 'Description', 'System'],
  extraInput: {
    participants: z.array(z.object({ kind: z.enum(PARTICIPANT_KINDS), id: zUuid }).strict()).max(100).optional(),
  },
  fields: [
    { name: 'title', label: 'Title', type: 'text', maxLength: 200, required: true, section: 'Meeting information', list: true },
    { name: 'startsAt', label: 'From', type: 'datetime', required: true, section: 'Meeting information', list: true },
    { name: 'endsAt', label: 'To', type: 'datetime', required: true, section: 'Meeting information', list: true },
    { name: 'allDay', label: 'All day', type: 'boolean', section: 'Meeting information', defaultValue: false },
    { name: 'meetingType', label: 'Type', type: 'picklist', options: MEETING_TYPES, section: 'Meeting information', list: true, defaultValue: 'Meeting',
      hint: 'Online asks for the platform and link, a field visit for the place; both record the purpose and outcome.' },
    { name: 'location', label: 'Location', type: 'text', maxLength: 300, section: 'Meeting information', list: true, hint: "The customer's address or a room.", ...forTypes('location') },
    { name: 'onlinePlatform', label: 'Platform', type: 'picklist', options: ONLINE_PLATFORMS, editableOptions: { set: 'onlinePlatform' }, section: 'Meeting information', ...forTypes('onlinePlatform') },
    { name: 'meetingLink', label: 'Meeting link', type: 'url', section: 'Meeting information', hint: 'The Teams, Zoom or Meet link to join.', ...forTypes('meetingLink') },
    { name: 'status', label: 'Status', type: 'picklist', options: MEETING_STATUSES, section: 'Meeting information', list: true, defaultValue: 'Planned' },
    { ...owner('Meeting information'), label: 'Host' },
    { name: 'visitPurpose', label: 'Purpose', type: 'picklist', options: VISIT_PURPOSES, editableOptions: { set: 'visitPurpose' }, section: 'Visit details', list: true, ...forTypes('visitPurpose') },
    { name: 'outcome', label: 'Outcome', type: 'textarea', section: 'Visit details', hint: 'What was discussed and agreed.', ...forTypes('outcome') },
    { name: 'nextAction', label: 'Next action', type: 'text', maxLength: 300, section: 'Visit details', ...forTypes('nextAction') },
    { name: 'followUpDate', label: 'Follow-up date', type: 'date', section: 'Visit details', ...forTypes('followUpDate') },
    ...activityLinks('Related to'),
    ...reminderRepeat('before'),
    { name: 'description', label: 'Agenda', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

const CALL: ModuleDef = {
  module: 'CALL', path: 'calls', label: 'Call', plural: 'Calls', delegate: 'call',
  titleFields: ['subject'], searchFields: ['subject'], defaultSort: '-startsAt',
  territory: false, sections: ['Call information', 'Related to', 'Reminder and repeat', 'Description', 'System'],
  features: { kanban: 'status' },
  fields: [
    { name: 'subject', label: 'Subject', type: 'text', maxLength: 200, required: true, section: 'Call information', list: true },
    { name: 'callType', label: 'Call type', type: 'picklist', options: CALL_TYPES, section: 'Call information', list: true, defaultValue: 'Outbound' },
    { name: 'status', label: 'Status', type: 'picklist', options: CALL_STATUSES, section: 'Call information', list: true, defaultValue: 'Scheduled',
      hint: 'Scheduled for a call to make; Completed to log one that happened.' },
    { name: 'startsAt', label: 'Call time', type: 'datetime', required: true, section: 'Call information', list: true },
    { name: 'durationMinutes', label: 'Duration (minutes)', type: 'integer', max: 1440, section: 'Call information', list: true },
    { name: 'purpose', label: 'Purpose', type: 'picklist', options: CALL_PURPOSES, editableOptions: {}, section: 'Call information' },
    { name: 'result', label: 'Result', type: 'picklist', options: CALL_RESULTS, editableOptions: {}, section: 'Call information', list: true },
    owner('Call information'),
    ...activityLinks('Related to'),
    ...reminderRepeat('before'),
    { name: 'description', label: 'Notes', type: 'textarea', section: 'Description' },
    ...SYSTEM,
  ],
};

/** Sidebar order. */
export const MODULE_DEFS: ModuleDef[] = [
  LEAD, CONTACT, ACCOUNT, DEAL, PRODUCT, QUOTE, SALES_ORDER, INVOICE, VENDOR, PURCHASE_ORDER, ASSET, TASK, MEETING, CALL,
];

const NUMERIC = ['integer', 'currency', 'percent', 'quantity'];

/** Register every module with the record engine, custom fields and lookups. Safe to call more than once. */
export function registerModules(): void {
  if (allModuleDefs().length) return;
  for (const def of MODULE_DEFS) {
    // The list's quick search also finds a record by its Record ID.
    if (!def.searchFields.includes('recordNo')) def.searchFields = [...def.searchFields, 'recordNo'];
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
