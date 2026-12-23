import type { z } from 'zod';
import type { ModuleName } from '../access/catalog';
import type { Tx } from '../database/database.service';
import type { FieldDef } from './fields';

/** What a hook may see and change while a record is written. Runs inside the write transaction. */
export interface WriteContext {
  tx: Tx;
  mode: 'create' | 'update';
  /** Validated request body (standard fields, customFields and module extras such as lines). */
  input: Record<string, unknown>;
  /** The row before the change (update only). */
  existing: Record<string, unknown> | null;
  /** Prisma data about to be written; hooks add or change keys. */
  data: Record<string, unknown>;
}

export interface ModuleHooks {
  /** Validate and derive data (names, totals, numbers) before the row is written. */
  beforeWrite?(ctx: WriteContext): Promise<void>;
  /** Write children (line items) after the row exists. */
  afterWrite?(ctx: WriteContext & { id: string }): Promise<void>;
  /** Refuse deletes that must not happen (issued invoices). */
  beforeDelete?(tx: Tx, row: Record<string, unknown>): Promise<void>;
  /** Extra keys for the single-record response (line items). */
  detail?(tx: Tx, row: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface RelatedList {
  module: ModuleName;
  /** Lookup field on the related module that points at this record. */
  field: string;
  label: string;
}

/** A business module served by the generic record engine. */
export interface ModuleDef {
  module: ModuleName;
  /** URL segment: /api/v1/<path>, and the web app's route. */
  path: string;
  label: string;
  plural: string;
  /** Prisma delegate name on the client: 'account'. */
  delegate: string;
  /** Fields that make the record's display name; joined with ' · '. */
  titleFields: readonly string[];
  /** Fields matched by the list's quick search (?q=). */
  searchFields: readonly string[];
  fields: readonly FieldDef[];
  sections: readonly string[];
  territory: boolean;
  defaultSort?: string;
  related?: readonly RelatedList[];
  /** Extra request keys beyond the standard fields (validated here, handled by hooks). */
  extraInput?: z.ZodRawShape;
  hooks?: ModuleHooks;
  /** UI features the web app switches on: line items, Kanban board, conversion actions. */
  /** kanban: the field a board view groups by (deals by pipeline stage, others by their status picklist). */
  /** activities: the field on tasks and meetings that points at this module (its Activities tab). */
  features?: { lines?: boolean; kanban?: string; actions?: readonly string[]; activities?: string };
}

const registry = new Map<ModuleName, ModuleDef>();

export function registerModule(def: ModuleDef): void {
  registry.set(def.module, def);
}

export function moduleDef(module: ModuleName): ModuleDef | undefined {
  return registry.get(module);
}

export function allModuleDefs(): ModuleDef[] {
  return [...registry.values()];
}

/** Display columns for lookups that point at non-record tables. */
export const SYSTEM_LOOKUP_DISPLAY: Record<string, readonly string[]> = {
  USER: ['name'],
  TERRITORY: ['name'],
  PIPELINE: ['name'],
  PIPELINE_STAGE: ['name', 'kind', 'probability'],
  ISSUING_ENTITY: ['code', 'legalName', 'stateCode'],
  WAREHOUSE: ['name', 'code'],
  CLOUD_TENANT: ['primaryDomain', 'name', 'directoryId', 'accountId'],
};

export function lookupDisplay(module: string): readonly string[] {
  return SYSTEM_LOOKUP_DISPLAY[module] ?? moduleDef(module as ModuleName)?.titleFields ?? ['name'];
}
