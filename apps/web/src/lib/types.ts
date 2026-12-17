export type ModuleName = 'ACCOUNT' | 'CONTACT' | 'LEAD' | 'DEAL' | 'QUOTE' | 'INVOICE' | string;
export type ModuleAction = 'view' | 'create' | 'edit' | 'delete' | 'import' | 'export';
export type FieldAccess = 'HIDDEN' | 'READ' | 'WRITE';

export interface Me {
  id: string;
  email: string;
  name: string;
  totpEnabled: boolean;
  role: { id: string; name: string; path: string };
  profile: { id: string; name: string };
  systemPermissions: string[];
  actorType: 'USER' | 'API_KEY';
  modules: Record<string, Record<ModuleAction, boolean>>;
  fieldAccess: Record<string, Record<string, FieldAccess>>;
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
