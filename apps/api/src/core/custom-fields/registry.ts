import type { Tx } from '../database/database.service';
import type { ModuleName } from '../access/catalog';

/** Minimal record access a module offers to cross-cutting engines (custom fields, lookups, filters). */
export interface RecordModule {
  /** Count rows matching a where clause (unique checks, lookup existence). */
  count(tx: Tx, where: Record<string, unknown>): Promise<number>;
  /** Standard fields that cannot be reused as custom field api names. */
  standardFields: readonly string[];
  /** Standard numeric fields a formula may reference. */
  numericFields: readonly string[];
  softDelete: boolean;
}

/**
 * Modules that support custom fields. Each business module registers itself here as it is built;
 * Phase 2 adds CONTACT, LEAD, DEAL and the activities.
 */
export const RECORD_MODULES: Partial<Record<ModuleName, RecordModule>> = {
  ACCOUNT: {
    count: (tx, where) => tx.account.count({ where }),
    standardFields: [
      'id', 'name', 'gstin', 'pan', 'industry', 'website', 'phone', 'billingStateCode', 'billingAddress', 'shippingAddress',
      'creditLimit', 'ownerId', 'territoryId', 'customFields', 'version', 'createdAt', 'updatedAt', 'deletedAt',
    ],
    numericFields: ['creditLimit'],
    softDelete: true,
  },
};

/** Targets a LOOKUP custom field may point at. */
export const LOOKUP_TARGETS: Record<string, (tx: Tx, id: string) => Promise<boolean>> = {
  ACCOUNT: async (tx, id) => (await tx.account.count({ where: { id, deletedAt: null } })) > 0,
  USER: async (tx, id) => (await tx.user.count({ where: { id } })) > 0,
};
