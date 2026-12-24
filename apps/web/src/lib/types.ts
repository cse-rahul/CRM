import type { PriceBook, Term } from './billing';
export type ModuleName = 'ACCOUNT' | 'CONTACT' | 'LEAD' | 'DEAL' | 'QUOTE' | 'INVOICE' | string;
export type ModuleAction = 'view' | 'create' | 'edit' | 'delete' | 'import' | 'export';
export type FieldAccess = 'HIDDEN' | 'READ' | 'WRITE';

export interface Me {
  id: string;
  email: string;
  name: string;
  totpEnabled: boolean;
  emailVerified?: boolean;
  tenant?: { id: string; slug: string; name: string; plan: string; trialEndsAt: string | null; seats?: number; subscriptionEndsAt?: string | null; subscriptionExpired?: boolean; logoUrl?: string | null };
  role: { id: string; name: string; path: string };
  profile: { id: string; name: string };
  systemPermissions: string[];
  actorType: 'USER' | 'API_KEY';
  modules: Record<string, Record<ModuleAction, boolean>>;
  fieldAccess: Record<string, Record<string, FieldAccess>>;
  /** Buttons turned off for this person in Settings → Buttons, as MODULE:button. */
  buttonsOff?: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  stateCode: string;
  pincode: string;
  country?: string;
}

export interface Account {
  id: string;
  name: string;
  gstin?: string | null;
  pan?: string | null;
  industry?: string | null;
  website?: string | null;
  phone?: string | null;
  billingStateCode?: string | null;
  billingAddress?: Address | null;
  shippingAddress?: Address | null;
  creditLimit?: string | null;
  ownerId: string;
  owner?: { id: string; name: string };
  territoryId?: string | null;
  customFields: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type CustomFieldType =
  | 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'DECIMAL' | 'CURRENCY' | 'DATE' | 'DATETIME' | 'BOOLEAN'
  | 'PICKLIST' | 'MULTI_PICKLIST' | 'EMAIL' | 'PHONE' | 'URL' | 'LOOKUP' | 'FORMULA';

export interface CustomFieldOptions {
  maxLength?: number;
  scale?: number;
  values?: string[];
  targetModule?: string;
  expression?: string;
}

/** As served to forms (GET /custom-fields). */
export interface CustomField {
  id: string;
  apiName: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  unique: boolean;
  options: CustomFieldOptions | null;
  sortOrder: number;
  readOnly: boolean;
  /** The layout section the field sits in (Settings → Layouts). */
  section?: string;
  /** Its column in the section (0 left, 1 right) and its place on the layout. */
  column?: number;
  position?: number;
}

/** As served to admins (GET /admin/custom-fields). */
export interface CustomFieldDefinition extends Omit<CustomField, 'readOnly'> {
  module: string;
  archivedAt: string | null;
  createdAt: string;
}

export interface TimelineItem {
  id: string;
  at: string;
  action: string;
  actorType: string;
  actor: { id: string; name: string } | null;
  changes: Record<string, { old: unknown; new: unknown }> | null;
  metadata: unknown;
}

export interface SearchHit {
  module: ModuleName;
  recordId: string;
  title: string;
  subtitle: string | null;
  score: number;
}

// ───────────── Record engine metadata (/meta/modules) ─────────────

export type FieldType =
  | 'text' | 'textarea' | 'email' | 'phone' | 'url'
  | 'integer' | 'currency' | 'percent' | 'quantity'
  | 'date' | 'datetime' | 'boolean' | 'picklist'
  | 'lookup' | 'state' | 'gstin' | 'pan' | 'address';

export interface FieldMeta {
  name: string;
  label: string;
  type: FieldType;
  section: string;
  /** Its column in the section (0 left, 1 right) and its place on the layout; none in the app's own sections. */
  column?: number;
  position?: number;
  required: boolean;
  readOnly: boolean;
  options?: string[];
  maxLength?: number;
  hint?: string;
  defaultValue?: unknown;
  /** Shown only when another field holds one of these values. */
  visibleWhen?: { field: string; in: string[] };
  lookup?: { module: string; path: string | null; relation: string };
  list: boolean;
  filterable: boolean;
  sortable: boolean;
  /** No two records may share a value (Settings → Layouts). */
  unique?: boolean;
  /** Lookups shown as one picker on forms: who a task or meeting is with, what it is about. */
  group?: 'who' | 'what';
}

export interface ModuleSummary {
  module: string;
  path: string;
  label: string;
  plural: string;
}

/** A field rule as the form applies it (Settings → Field rules). */
export interface FieldRule {
  id: string;
  name: string;
  conditionField: string;
  operator: 'IN' | 'NOT_IN' | 'EMPTY' | 'NOT_EMPTY';
  values: string[];
  requiredFields: string[];
  showFields: string[];
  hideFields: string[];
  askInPopup: boolean;
  isActive?: boolean;
  module?: string;
}

export interface ModuleMeta extends ModuleSummary {
  titleFields: string[];
  sections: string[];
  defaultSort: string;
  fields: FieldMeta[];
  customFields: CustomField[];
  related: { module: string; field: string; label: string; path: string; plural: string }[];
  /** activities: the field on tasks and meetings that points at this module (the record's Activities tab). */
  features: { lines?: boolean; kanban?: string; actions?: string[]; activities?: string };
  can: Record<ModuleAction, boolean>;
  /** Each button of the module: false when Settings → Buttons turned it off for this person. */
  buttons?: Record<string, boolean>;
  fieldRules?: FieldRule[];
}

/** A record as the API returns it: standard fields, lookups as { id, …display }, customFields. */
export type RecordRow = Record<string, unknown> & {
  id: string;
  version: number;
  customFields?: Record<string, unknown>;
};

export interface ListPage<T = RecordRow> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export interface FilterCondition {
  field: string;
  op: 'eq' | 'ne' | 'contains' | 'startsWith' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'isEmpty' | 'isNotEmpty' | 'includes' | 'period' | 'lastDays' | 'nextDays' | 'between' | 'on';
  value?: unknown;
}

export interface PipelineStage {
  id: string;
  name: string;
  kind: 'OPEN' | 'WON' | 'LOST';
  probability: number;
  sortOrder: number;
  requiredFields: string[];
}

export interface Pipeline {
  id: string;
  name: string;
  isDefault: boolean;
  stages: PipelineStage[];
}

export interface IssuingEntityOption {
  id: string;
  code: string;
  legalName: string;
  gstin: string;
  stateCode: string;
}

export interface LineSnapshot {
  kind: 'ADD_SEATS' | 'CO_TERM' | 'RENEWAL';
  billingCycle: 'MONTHLY' | 'ANNUAL';
  listPrice: string;
  unitPrice: string;
  effectiveDate: string;
  periodStart: string;
  periodEnd: string;
  endDate: string;
  remainingDays?: number;
  cycleDays?: number;
  seatsBefore?: number;
  /** CONTRACT: the customer's contracted rate on the subscription; PRICE_BOOK: today's price book. */
  priceSource?: 'CONTRACT' | 'PRICE_BOOK';
}

export interface DocLine {
  id?: string;
  productId?: string | null;
  product?: ({ id: string; name: string; category?: string; billingType?: string; warrantyMonths?: number | null; licencePublisher?: string | null } & PriceBook) | null;
  description: string;
  /** Recurring lines: Monthly, Quarterly, Half-yearly or Annual. */
  billingTerm?: Term | null;
  /** Add-on lines: the original order line. */
  parentLineId?: string | null;
  /** Licence changes: the subscription this line adds users to or renews. */
  subscriptionId?: string | null;
  subscriptionAction?: 'ADD_SEATS' | 'RENEWAL' | null;
  /** Pricing frozen when the line was made (list price, days, end date). */
  snapshot?: LineSnapshot | null;
  /** Invoice lines: the order line they bill. */
  orderLineId?: string | null;
  /** Invoice lines: what the line covers (Warranty, AMC, Subscription, Support) and from when to when. */
  coverageType?: string | null;
  coverageStart?: string | null;
  coverageEnd?: string | null;
  serviceStart?: string | null;
  serviceEnd?: string | null;
  termEnd?: string | null;
  hsnSac?: string | null;
  isService: boolean;
  quantity: string;
  unit?: string | null;
  unitPrice: string;
  discountPercent: string;
  taxRate: string;
  taxable?: string;
  cgst?: string;
  sgst?: string;
  igst?: string;
  total?: string;
}
