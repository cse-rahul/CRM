import { Controller, Get, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { config } from '../../config';
import type { ModuleName } from '../../core/access/catalog';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { MailService, simpleMail } from '../../core/mail/mail.service';
import { moduleDef } from '../../core/records/module-def';
import { ZodPipe } from '../../core/validation/zod';

export type NotificationKind = 'REMINDER' | 'ASSIGNED' | 'INVITED';

export interface NewNotification {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  module?: string;
  recordId?: string;
}

export interface NotificationOut {
  id: string; kind: string; title: string; body: string | null; module: string | null; recordId: string | null;
  path: string | null; readAt: Date | null; createdAt: Date;
}

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unread: z.enum(['true', 'false']).optional(),
});

/** Where a notification leads in the app: the record's page. */
const pathOf = (module: string | null, recordId: string | null) => {
  const def = module ? moduleDef(module as ModuleName) : undefined;
  return def && recordId ? `/${def.path}/${recordId}` : null;
};

/**
 * In-app notifications, each for one user, with an email copy. A notification is written in the same transaction
 * as the change behind it; its email is sent afterwards by the scheduler (see ActivityScheduler.mailPending), so a
 * write that rolls back neither notifies nor mails.
 */
@Injectable()
export class NotificationsService {
  private readonly log = new Logger('Notifications');

  constructor(private readonly db: DatabaseService, private readonly mail: MailService) {}

  /** Notify each user once (duplicates and empty ids dropped). Users who are not active are skipped. */
  async notify(tx: Tx, tenantId: string, userIds: (string | null | undefined)[], n: NewNotification): Promise<number> {
    const ids = [...new Set(userIds.filter((x): x is string => !!x))];
    if (!ids.length) return 0;
    const active = await tx.user.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true } });
    if (!active.length) return 0;
    await tx.notification.createMany({
      data: active.map((u) => ({
        tenantId, userId: u.id, kind: n.kind, title: n.title.slice(0, 300), body: n.body?.slice(0, 2000) ?? null,
        module: n.module ?? null, recordId: n.recordId ?? null,
      })),
    });
    return active.length;
  }

  async list(limit: number, unreadOnly: boolean): Promise<{ items: NotificationOut[]; unread: number }> {
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      const where = { userId: p.userId, ...(unreadOnly ? { readAt: null } : {}) };
      const [rows, unread] = await Promise.all([
        tx.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
        tx.notification.count({ where: { userId: p.userId, readAt: null } }),
      ]);
      return {
        unread,
        items: rows.map((r) => ({
          id: r.id, kind: r.kind, title: r.title, body: r.body, module: r.module, recordId: r.recordId,
          path: pathOf(r.module, r.recordId), readAt: r.readAt, createdAt: r.createdAt,
        })),
      };
    });
  }

  async markRead(id: string): Promise<void> {
    const p = RequestContext.principal();
    const n = await this.db.tx((tx) => tx.notification.updateMany({ where: { id, userId: p.userId, readAt: null }, data: { readAt: new Date() } }));
    if (!n.count) {
      const exists = await this.db.tx((tx) => tx.notification.count({ where: { id, userId: p.userId } }));
      if (!exists) throw AppError.notFound('Notification not found');
    }
  }

  async markAllRead(): Promise<number> {
    const p = RequestContext.principal();
    const n = await this.db.tx((tx) => tx.notification.updateMany({ where: { userId: p.userId, readAt: null }, data: { readAt: new Date() } }));
    return n.count;
  }

  /** Email one notification that has not been mailed yet. Claimed first, so two schedulers never mail it twice. */
  async mailOne(tenantId: string, id: string): Promise<boolean> {
    const found = await this.db.tx(async (tx) => {
      const claimed = await tx.notification.updateMany({ where: { id, emailedAt: null }, data: { emailedAt: new Date() } });
      if (!claimed.count) return null;
      return tx.notification.findUnique({ where: { id }, include: { user: { select: { email: true, name: true, status: true } } } });
    }, { tenantId });
    if (!found || found.user.status !== 'ACTIVE') return false;
    const path = pathOf(found.module, found.recordId);
    const lines = [found.body ?? ''].filter(Boolean);
    try {
      await this.mail.send(simpleMail(found.user.email, found.title, found.title, lines,
        path ? { label: 'Open', url: `${config().WEB_URL}${path}` } : undefined));
    } catch (e) {
      this.log.error(`Could not email notification ${id}: ${(e as Error).message}`);
    }
    return true;
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.notifications.list(q.limit, q.unread === 'true');
  }

  @Post('read-all')
  async readAll() {
    return { updated: await this.notifications.markAllRead() };
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.notifications.markRead(id);
  }
}
