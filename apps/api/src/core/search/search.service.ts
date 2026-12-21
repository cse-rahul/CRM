import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { DatabaseService } from '../database/database.service';
import { ZodPipe } from '../validation/zod';

/** Modules in the search index, and which fields make a result's subtitle (first visible non-empty one). */
export const SEARCHABLE: Partial<Record<ModuleName, { subtitle: string[]; territory: boolean }>> = {
  LEAD: { subtitle: ['company', 'email', 'phone', 'mobile'], territory: true },
  CONTACT: { subtitle: ['email', 'phone', 'mobile', 'title'], territory: true },
  ACCOUNT: { subtitle: ['gstin', 'industry', 'phone', 'website'], territory: true },
  DEAL: { subtitle: ['dealType', 'nextStep'], territory: true },
  PRODUCT: { subtitle: ['code', 'hsnSac', 'vendorName'], territory: true },
  QUOTE: { subtitle: ['status', 'customerGstin'], territory: true },
  SALES_ORDER: { subtitle: ['status', 'customerPoNumber', 'customerGstin'], territory: true },
  INVOICE: { subtitle: ['status', 'customerGstin'], territory: true },
  VENDOR: { subtitle: ['code', 'gstin', 'email', 'phone', 'contactPerson'], territory: false },
  PURCHASE_ORDER: { subtitle: ['status', 'vendorReference', 'vendorGstin'], territory: false },
  ASSET: { subtitle: ['status'], territory: false },
  TASK: { subtitle: ['status', 'dueDate'], territory: false },
  MEETING: { subtitle: ['location', 'status'], territory: false },
  CALL: { subtitle: ['callType', 'status', 'result'], territory: false },
};

export interface SearchHit {
  module: ModuleName;
  recordId: string;
  title: string;
  subtitle: string | null;
  score: number;
}

const SearchQuery = z.object({
  q: z.string().trim().min(2).max(100),
  modules: z.string().optional().transform((v) => (v ? v.split(',').map((s) => s.trim().toUpperCase()) : undefined)),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** Up to this many hits from each module (for results grouped by module), instead of the best `limit` overall. */
  perModule: z.coerce.number().int().min(1).max(25).optional(),
});

/** Words to prefix-match: 'acme inf' → 'acme:* & inf:*'. Only letters and digits survive. */
export function toTsQuery(q: string): string | null {
  const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  return words.length ? words.map((w) => `${w}:*`).join(' & ') : null;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Global search over the SearchDocument index: full-text prefix match on title and fields, plus trigram
 * similarity on the title for typos. Each module's rows are limited by the same scope builder the list
 * views use, and a profile's hidden fields are left out of both matching and the subtitle.
 */
@Injectable()
export class SearchService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  async search(q: string, modules: string[] | undefined, limit: number, perModule?: number): Promise<SearchHit[]> {
    const tsq = toTsQuery(q);
    if (!tsq) return [];
    const wanted = (Object.keys(SEARCHABLE) as ModuleName[]).filter((m) => !modules || modules.includes(m));
    const found = await Promise.all(wanted.map((m) => this.searchModule(m, q, tsq, perModule ?? limit)));
    const hits = found.flat().sort((a, b) => b.score - a.score);
    return perModule ? hits : hits.slice(0, limit);
  }

  private async searchModule(module: ModuleName, q: string, tsq: string, limit: number): Promise<SearchHit[]> {
    if (!(await this.access.can(module, 'view'))) return [];
    const cfg = SEARCHABLE[module]!;
    const spec = await this.access.scopeSpec(module, 'view', cfg.territory);
    const hidden = [...(await this.access.hiddenFields(module))];
    const scope = this.access.scopeSql(spec, 'd', 'r');

    // With hidden fields, match against a vector built without them; otherwise use the stored one.
    const vector = hidden.length
      ? Prisma.sql`(setweight(to_tsvector('simple', d.title), 'A') || setweight(to_tsvector('simple', search_text(d.fields - ${hidden}::text[])), 'B'))`
      : Prisma.sql`d.tsv`;
    // Record IDs (LD-000123): the text parser splits them at the hyphen, so they match as a prefix of the ID itself.
    const idMatch = hidden.includes('recordNo')
      ? Prisma.sql`false`
      : Prisma.sql`coalesce(d.fields->>'recordNo', '') ILIKE ${`${escapeLike(q.trim())}%`}`;

    const rows = await this.db.tx((tx) =>
      tx.$queryRaw<{ recordId: string; title: string; fields: Record<string, string>; score: number }[]>`
        SELECT d."recordId", d.title, d.fields,
               (ts_rank(${vector}, query) + similarity(d.title, ${q}) + CASE WHEN ${idMatch} THEN 1 ELSE 0 END)::float8 AS score
        FROM "SearchDocument" d
        LEFT JOIN "User" u ON u.id = d."ownerId"
        LEFT JOIN "Role" r ON r.id = u."roleId",
             to_tsquery('simple', ${tsq}) AS query
        WHERE d.module = ${module}
          AND (${vector} @@ query OR d.title % ${q} OR d.title ILIKE ${`%${escapeLike(q)}%`} OR ${idMatch})
          AND ${scope}
        ORDER BY score DESC, d.title
        LIMIT ${limit}`,
    );

    const hiddenSet = new Set(hidden);
    return rows.map((r) => ({
      module,
      recordId: r.recordId,
      title: r.title,
      subtitle: cfg.subtitle.filter((f) => !hiddenSet.has(f)).map((f) => r.fields[f]).find((v) => !!v) ?? null,
      score: Math.round(r.score * 1000) / 1000,
    }));
  }
}

@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  async find(@Query(new ZodPipe(SearchQuery)) query: z.infer<typeof SearchQuery>) {
    return { items: await this.search.search(query.q, query.modules, query.limit, query.perModule) };
  }
}
