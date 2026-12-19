/** Business modules that profiles grant access to. Later phases add theirs here. */
export const MODULES = [
  'ACCOUNT', 'CONTACT', 'LEAD', 'DEAL', 'TASK', 'CALL', 'MEETING', 'NOTE', 'CAMPAIGN',
  'PRODUCT', 'PRICE_BOOK', 'QUOTE', 'SALES_ORDER', 'ASSET',
  'VENDOR', 'PURCHASE_ORDER', 'INVENTORY',
  'INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'PAYMENT', 'DOCUMENT', 'REPORT', 'DASHBOARD',
] as const;
export type ModuleName = (typeof MODULES)[number];

/**
 * Catalogue modules: reference data the whole organisation sells from (products, price books). Anyone whose
 * profile can view one sees every record, so a quote or invoice can always pick from the full catalogue.
 * Who may change them still follows the profile's edit scope.
 */
export const SHARED_MODULES: readonly ModuleName[] = ['PRODUCT', 'PRICE_BOOK'];
export const isSharedModule = (m: ModuleName): boolean => SHARED_MODULES.includes(m);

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
