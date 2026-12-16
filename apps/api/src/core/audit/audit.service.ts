import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import type { ModuleName } from '../access/catalog';
import { DatabaseService } from '../database/database.service';

export interface TimelineFilter {
  actions?: string[];
  actorId?: string;
  from?: Date;
  to?: Date;
  cursor?: string; // ISO timestamp of the last item seen
  limit?: number;
}

export interface TimelineItem {
  id: string;
  at: string;
  action: string;
  actorType: string;
  actor: { id: string; name: string } | null;
  changes: unknown;
  metadata: unknown;
}

/**
 * Reads the audit trail. Writing is done only by the database trigger (see the database_rules migration),
 * so no module can forget to audit a change.
 */
@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  /** Callers must first check that the record is visible to the user (404 otherwise). */
  async timeline(module: ModuleName, recordId: string, f: TimelineFilter = {}): Promise<{ items: TimelineItem[]; nextCursor: string | null }> {
    const limit = Math.min(f.limit ?? 50, 200);
    const rows = await this.db.tx((tx) =>
      tx.auditEvent.findMany({
        where: {
          module,
          recordId,
          ...(f.actions?.length ? { action: { in: f.actions } } : {}),
          ...(f.actorId ? { actorId: f.actorId } : {}),
          createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}), ...(f.cursor ? { lt: new Date(f.cursor) } : {}) },
        },
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
      }),
    );
    const page = rows.slice(0, limit);
    const actorIds = [...new Set(page.map((r) => r.actorId).filter((x): x is string => !!x))];
    const actors = actorIds.length
      ? await this.db.tx((tx) => tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }))
      : [];
    const byId = new Map(actors.map((a) => [a.id, a]));
    const items: TimelineItem[] = [];
    for (const r of page) {
      items.push({
        id: r.id,
        at: r.createdAt.toISOString(),
        action: r.action,
        actorType: r.actorType,
        actor: r.actorId ? byId.get(r.actorId) ?? { id: r.actorId, name: 'Unknown user' } : null,
        changes: await this.access.maskChanges(module, r.changes),
        metadata: r.metadata,
      });
    }
    return { items, nextCursor: rows.length > limit ? page[page.length - 1]!.createdAt.toISOString() : null };
  }

  /** Tenant-wide audit log for holders of audit.view. */
  async search(f: TimelineFilter & { module?: string }) {
    const limit = Math.min(f.limit ?? 50, 200);
    const rows = await this.db.tx((tx) =>
      tx.auditEvent.findMany({
        where: {
          ...(f.module ? { module: f.module } : {}),
          ...(f.actorId ? { actorId: f.actorId } : {}),
          ...(f.actions?.length ? { action: { in: f.actions } } : {}),
          createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}), ...(f.cursor ? { lt: new Date(f.cursor) } : {}) },
        },
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
      }),
    );
    const page = rows.slice(0, limit);
    return { items: page, nextCursor: rows.length > limit ? page[page.length - 1]!.createdAt.toISOString() : null };
  }
}
