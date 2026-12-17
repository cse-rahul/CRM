import { z } from 'zod';
import { FilterParam } from './filter';

/** Shared list parameters: cursor pagination, search, sort and column chooser. */
export const ListQuery = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  sort: z.string().regex(/^-?[A-Za-z]+$/).optional(), // 'name' or '-createdAt'
  fields: z.string().regex(/^[A-Za-z,]+$/).optional(), // 'name,gstin,ownerId'
  filter: FilterParam.optional(), // JSON array, see filter.ts
  /** Page by position (page numbers in the UI); cursor stays the fast way for long scrolls and exports. */
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  /** count=true adds the total number of matching records. */
  count: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});
export type ListQuery = z.infer<typeof ListQuery>;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Prisma orderBy with a unique tiebreaker so cursor pagination is stable. */
export function orderBy(sort: string | undefined, allowed: readonly string[], fallback = '-createdAt') {
  const s = sort && allowed.includes(sort.replace(/^-/, '')) ? sort : fallback;
  const desc = s.startsWith('-');
  const field = s.replace(/^-/, '');
  return [{ [field]: desc ? 'desc' : 'asc' }, { id: desc ? 'desc' : 'asc' }] as Record<string, 'asc' | 'desc'>[];
}

/** Prisma select from the column chooser; id is always included. Unknown fields are ignored. */
export function selectFields(fields: string | undefined, allowed: readonly string[]): Record<string, true> | undefined {
  if (!fields) return undefined;
  const chosen = fields.split(',').filter((f) => allowed.includes(f));
  return Object.fromEntries(['id', 'version', ...chosen].map((f) => [f, true])) as Record<string, true>;
}

export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
}
