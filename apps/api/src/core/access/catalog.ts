/** Business modules that profiles grant access to. Later phases add theirs here. */
export const MODULES = [
  'ACCOUNT', 'CONTACT', 'LEAD', 'DEAL', 'TASK', 'CALL', 'MEETING', 'NOTE', 'CAMPAIGN',
  'PRODUCT', 'PRICE_BOOK', 'QUOTE', 'SALES_ORDER', 'SUBSCRIPTION', 'ASSET',
  'VENDOR', 'PURCHASE_ORDER', 'INVENTORY',
  'INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'PAYMENT', 'DOCUMENT', 'REPORT', 'DASHBOARD',
] as const;
export type ModuleName = (typeof MODULES)[number];

export type ModuleAction = 'view' | 'create' | 'edit' | 'delete' | 'import' | 'export';

/** Special actions, granted per profile in Profile.systemPermissions. */
export const SYSTEM_PERMISSIONS = [
  'audit.view',
  'audit.export',
  'settings.manage',
  'users.manage',
  'profiles.manage',
  'recycle.restore',
  'api_keys.manage',
  'invoice.cancel_irn',
  'gst.export',
  'migration.run',
] as const;
export type SystemPermission = (typeof SYSTEM_PERMISSIONS)[number];
