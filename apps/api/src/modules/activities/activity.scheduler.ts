import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { config } from '../../config';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { NotificationsService } from './notifications';
import { makeNextOccurrence, type RepeatModule } from './repeat';

const EVERY_MS = 30_000;
const BATCH = 100;

const when = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', dateStyle: 'medium' });

interface Work { kind: 'REMINDER' | 'REPEAT'; module: RepeatModule; tenant_id: string; id: string }

/**
 * The background work of activities, every 30 seconds:
 * - reminders that are due become notifications (task owner; meeting host and invited users; call owner),
 * - repeating tasks, meetings and calls get their next occurrence (a task when its due date has passed, the
 *   others when they start; completing a task repeats it at once, in ActivityHooks),
 * - notifications not yet emailed are emailed.
 * Each item is claimed in its own transaction before it is acted on, so running several API instances is safe and
 * one bad record does not stop the rest. Tests call tick() instead of the timer.
 */
@Injectable()
export class ActivityScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('ActivityScheduler');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: DatabaseService, private readonly notifications: NotificationsService) {}

  onApplicationBootstrap(): void {
    if (config().NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error((e as Error).message)), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Returns what it did, for tests and logs. */
  async tick(now = new Date()): Promise<{ reminders: number; repeats: number; emails: number }> {
    if (this.running) return { reminders: 0, repeats: 0, emails: 0 };
    this.running = true;
    try {
      let reminders = 0, repeats = 0, emails = 0;
      const work = await this.db.client.$queryRaw<Work[]>`SELECT kind, module, tenant_id, id FROM due_activity_work(${BATCH}::int)`;
      for (const w of work) {
        try {
          if (w.kind === 'REMINDER') reminders += await this.remind(w, now);
          else repeats += await this.repeat(w, now);
        } catch (e) {
          this.log.error(`${w.kind} ${w.module} ${w.id}: ${(e as Error).message}`);
        }
      }
      const mail = await this.db.client.$queryRaw<{ tenant_id: string; id: string }[]>`SELECT tenant_id, id FROM due_notification_mail(${BATCH}::int)`;
      for (const m of mail) {
        try {
          if (await this.notifications.mailOne(m.tenant_id, m.id)) emails++;
        } catch (e) {
          this.log.error(`mail ${m.id}: ${(e as Error).message}`);
        }
      }
      return { reminders, repeats, emails };
    } finally {
      this.running = false;
    }
  }

  private async remind(w: Work, now: Date): Promise<number> {
    return this.db.tx(async (tx) => {
      const where = { id: w.id, reminderSentAt: null, reminderAt: { lte: now } };
      const data = { reminderSentAt: now };
      const claimed = w.module === 'TASK' ? await tx.task.updateMany({ where, data })
        : w.module === 'MEETING' ? await tx.meeting.updateMany({ where, data })
        : await tx.call.updateMany({ where, data });
      if (!claimed.count) return 0;
      const n = await this.reminderOf(tx, w.module, w.id);
      if (!n) return 0;
      await this.notifications.notify(tx, w.tenant_id, n.to, { kind: 'REMINDER', title: n.title, body: n.body, module: w.module, recordId: w.id });
      return 1;
    }, { tenantId: w.tenant_id });
  }

  private async reminderOf(tx: Tx, module: RepeatModule, id: string): Promise<{ to: string[]; title: string; body: string } | null> {
    if (module === 'TASK') {
      const t = await tx.task.findUnique({ where: { id }, select: { subject: true, dueDate: true, priority: true, ownerId: true } });
      if (!t) return null;
      return { to: [t.ownerId], title: `Task reminder: ${t.subject}`, body: [t.dueDate ? `Due ${day.format(t.dueDate)}` : 'No due date', `${t.priority} priority`].join(' · ') };
    }
    if (module === 'MEETING') {
      const m = await tx.meeting.findUnique({ where: { id }, select: { title: true, startsAt: true, location: true, allDay: true, ownerId: true } });
      if (!m) return null;
      const invited = await tx.meetingParticipant.findMany({ where: { meetingId: id, kind: 'USER' }, select: { refId: true } });
      const at = m.allDay ? `${day.format(new Date(m.startsAt.getTime() + 330 * 60_000))}, all day` : when.format(m.startsAt);
      return { to: [m.ownerId, ...invited.map((p) => p.refId)], title: `Meeting reminder: ${m.title}`, body: [at, m.location].filter(Boolean).join(' · ') };
    }
    const c = await tx.call.findUnique({ where: { id }, select: { subject: true, startsAt: true, callType: true, ownerId: true } });
    if (!c) return null;
    return { to: [c.ownerId], title: `Call reminder: ${c.subject}`, body: `${c.callType} call at ${when.format(c.startsAt)}` };
  }

  private async repeat(w: Work, now: Date): Promise<number> {
    return this.db.tx(async (tx) => {
      const where = { id: w.id, repeatedAt: null };
      const data = { repeatedAt: now };
      const claimed = w.module === 'TASK' ? await tx.task.updateMany({ where, data })
        : w.module === 'MEETING' ? await tx.meeting.updateMany({ where, data })
        : await tx.call.updateMany({ where, data });
      if (!claimed.count) return 0;
      return (await makeNextOccurrence(tx, w.module, w.id, now)) ? 1 : 0;
    }, { tenantId: w.tenant_id });
  }
}
