import { Injectable, type OnModuleInit } from '@nestjs/common';
import { RequestContext } from '../../core/context/request-context';
import type { Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { moduleDef, type WriteContext } from '../../core/records/module-def';
import { NotificationsService } from './notifications';
import { makeNextOccurrence, reminderFor } from './repeat';
import { MEETING_TYPE_FIELDS } from '../defs';

type Row = Record<string, unknown>;

/** Merged view of a record during a write: new values over the stored ones. */
const merged = (ctx: WriteContext, key: string) => (key in ctx.data ? ctx.data[key] : ctx.existing?.[key]);
const invalid = (path: string, message: string) => AppError.badRequest('VALIDATION_FAILED', `${path}: ${message}`, [{ path, message }]);

/** Links that carry their account: picking one of these also links the task or meeting to the record's account. */
const ACCOUNT_FROM: { field: string; model: 'deal' | 'quote' | 'salesOrder' | 'invoice' }[] = [
  { field: 'dealId', model: 'deal' },
  { field: 'quoteId', model: 'quote' },
  { field: 'salesOrderId', model: 'salesOrder' },
  { field: 'invoiceId', model: 'invoice' },
];
const WHAT_LINKS = ['accountId', 'dealId', 'quoteId', 'salesOrderId', 'invoiceId', 'purchaseOrderId', 'vendorId'];
const OTHER_LINKS = ['contactId', ...WHAT_LINKS];

export interface ParticipantInput { kind: 'USER' | 'CONTACT' | 'LEAD'; id: string }
export interface Participant { kind: 'USER' | 'CONTACT' | 'LEAD'; id: string; name: string; email: string | null }

/**
 * Rules shared by tasks and meetings:
 * - A lead is not yet a customer, so a lead's activity links to nothing else (converting the lead moves it to the
 *   contact, account and deal).
 * - Linking a deal, quote, order or invoice also links its account, so the account's Activities tab shows it.
 * - Linking a contact links the contact's account too, when the activity is not about another account or record
 *   (an account that only came from the previous contact is replaced by the new contact's).
 */
async function links(ctx: WriteContext): Promise<void> {
  const { tx } = ctx;
  const contactId = ctx.data.contactId;
  if (typeof contactId === 'string' && contactId !== ctx.existing?.contactId) {
    const accountOf = async (id: unknown) => (typeof id === 'string'
      ? (await tx.contact.findUnique({ where: { id }, select: { accountId: true } }))?.accountId ?? null : null);
    let about = WHAT_LINKS.some((k) => merged(ctx, k));
    const onlyOldAccount = !('accountId' in ctx.data) && !!ctx.existing?.accountId
      && WHAT_LINKS.every((k) => k === 'accountId' || !merged(ctx, k))
      && ctx.existing.accountId === (await accountOf(ctx.existing.contactId));
    if (onlyOldAccount) about = false;
    if (!about) {
      const accountId = await accountOf(contactId);
      if (accountId) ctx.data.accountId = accountId;
      else if (onlyOldAccount) ctx.data.accountId = null;
    }
  }
  for (const { field, model } of ACCOUNT_FROM) {
    const id = ctx.data[field];
    if (typeof id !== 'string' || id === ctx.existing?.[field]) continue;
    const row = await (tx[model] as unknown as { findUnique(a: unknown): Promise<{ accountId: string | null } | null> })
      .findUnique({ where: { id }, select: { accountId: true } });
    if (row?.accountId) ctx.data.accountId = row.accountId;
  }
  if (merged(ctx, 'leadId')) {
    const other = OTHER_LINKS.find((k) => merged(ctx, k));
    if (other) throw invalid('leadId', 'A lead’s task or meeting cannot also be linked to a contact, account, deal or document. Convert the lead, or remove the lead');
  }
}

const time = (d: Date | null | undefined) => (d instanceof Date ? d.getTime() : null);

/** A changed reminder time goes out again (a moved meeting reminds before its new start). */
function rearm(ctx: WriteContext): void {
  if ('reminderAt' in ctx.data && time(ctx.data.reminderAt as Date | null) !== time(ctx.existing?.reminderAt as Date | null)) {
    ctx.data.reminderSentAt = null;
  }
}

/** Meetings and calls remind a chosen time before they start: reminderAt follows the choice and the start. */
function reminderFromStart(ctx: WriteContext): void {
  if (ctx.mode === 'create' || 'reminder' in ctx.data || 'startsAt' in ctx.data) {
    ctx.data.reminderAt = reminderFor(merged(ctx, 'reminder'), merged(ctx, 'startsAt'));
  }
  rearm(ctx);
}

/**
 * Derived fields and rules of tasks, meetings and calls: links, reminders, repeats, a meeting's participants, and
 * the notifications a change sends (a record given to someone else, a meeting someone is invited to).
 */
@Injectable()
export class ActivityHooks implements OnModuleInit {
  constructor(private readonly notifications: NotificationsService) {}

  onModuleInit(): void {
    moduleDef('TASK')!.hooks = {
      beforeWrite: async (ctx) => {
        await links(ctx);
        // Completed: stamped when the status becomes Completed, cleared when it moves back.
        if ('status' in ctx.data && ctx.data.status !== ctx.existing?.status) {
          ctx.data.completedAt = ctx.data.status === 'Completed' ? new Date() : null;
          // Completing a repeating task makes the next one now rather than when the due date passes.
          if (ctx.data.status === 'Completed' && merged(ctx, 'repeat') !== 'Never' && merged(ctx, 'repeat') && !ctx.existing?.repeatedAt) {
            ctx.data.repeatedAt = new Date();
          }
        }
        rearm(ctx);
      },
      afterWrite: async (ctx) => {
        if (ctx.data.repeatedAt instanceof Date) await makeNextOccurrence(ctx.tx, 'TASK', ctx.id);
        await this.assigned(ctx, 'TASK', 'task', merged(ctx, 'subject') as string);
      },
    };

    moduleDef('MEETING')!.hooks = {
      beforeWrite: async (ctx) => {
        await links(ctx);
        const starts = merged(ctx, 'startsAt') as Date | undefined;
        const ends = merged(ctx, 'endsAt') as Date | undefined;
        if (starts && ends && ends.getTime() < starts.getTime()) throw invalid('endsAt', 'The meeting ends before it starts');
        reminderFromStart(ctx);
        // A meeting keeps only its own kind's fields: an online one no place, a field visit no link.
        const type = (merged(ctx, 'meetingType') as string | null) ?? 'Meeting';
        for (const [field, types] of Object.entries(MEETING_TYPE_FIELDS)) {
          if ((types as readonly string[]).includes(type)) continue;
          if (ctx.mode === 'create' || 'meetingType' in ctx.data || field in ctx.data) ctx.data[field] = null;
        }
      },
      afterWrite: async (ctx) => {
        const list = ctx.input.participants as ParticipantInput[] | undefined;
        if (list) await this.setParticipants(ctx.tx, ctx.id, list, merged(ctx, 'ownerId') as string, merged(ctx, 'title') as string);
        else if (ctx.mode === 'update' && 'ownerId' in ctx.data) await this.syncShares(ctx.tx, ctx.id, ctx.data.ownerId as string);
        await this.assigned(ctx, 'MEETING', 'meeting', merged(ctx, 'title') as string);
      },
      detail: async (tx, row) => ({ participants: await participantsOf(tx, row.id as string) }),
    };

    moduleDef('CALL')!.hooks = {
      beforeWrite: async (ctx) => {
        await links(ctx);
        reminderFromStart(ctx);
      },
      afterWrite: async (ctx) => {
        await this.assigned(ctx, 'CALL', 'call', merged(ctx, 'subject') as string);
      },
    };
  }

  /** Tell the new owner when someone else gives them a task, meeting or call. */
  private async assigned(ctx: WriteContext & { id: string }, module: string, noun: string, subject: string): Promise<void> {
    const p = RequestContext.principal();
    const owner = merged(ctx, 'ownerId') as string | undefined;
    const changed = ctx.mode === 'create' || ('ownerId' in ctx.data && ctx.data.ownerId !== ctx.existing?.ownerId);
    if (!owner || !changed || owner === p.userId) return;
    const by = await ctx.tx.user.findUnique({ where: { id: p.userId }, select: { name: true } });
    await this.notifications.notify(ctx.tx, p.tenantId, [owner], {
      kind: 'ASSIGNED', title: `${by?.name ?? 'Someone'} gave you a ${noun}: ${subject}`, module, recordId: ctx.id,
    });
  }

  /** Replace a meeting's participants. Contacts and leads must exist; users must be active. */
  private async setParticipants(tx: Tx, meetingId: string, list: ParticipantInput[], ownerId: string, title: string): Promise<void> {
    const p = RequestContext.principal();
    const unique = [...new Map(list.map((x) => [`${x.kind}:${x.id}`, x])).values()];
    const ids = (kind: ParticipantInput['kind']) => unique.filter((x) => x.kind === kind).map((x) => x.id);
    const [users, contacts, leads] = await Promise.all([
      tx.user.findMany({ where: { id: { in: ids('USER') }, status: 'ACTIVE' }, select: { id: true } }),
      tx.contact.findMany({ where: { id: { in: ids('CONTACT') }, deletedAt: null }, select: { id: true } }),
      tx.lead.findMany({ where: { id: { in: ids('LEAD') }, deletedAt: null }, select: { id: true } }),
    ]);
    const found = new Set([...users, ...contacts, ...leads].map((r) => r.id));
    const missing = unique.find((x) => !found.has(x.id));
    if (missing) throw invalid('participants', `No ${missing.kind === 'USER' ? 'active user' : missing.kind.toLowerCase()} with id ${missing.id}`);

    const current = await tx.meetingParticipant.findMany({ where: { meetingId } });
    const key = (x: { kind: string; refId?: string; id?: string }) => `${x.kind}:${x.refId ?? x.id}`;
    const wanted = new Set(unique.map(key));
    const stale = current.filter((c) => !wanted.has(key(c)));
    if (stale.length) await tx.meetingParticipant.deleteMany({ where: { id: { in: stale.map((c) => c.id) } } });
    const have = new Set(current.map(key));
    const fresh = unique.filter((x) => !have.has(key(x)));
    if (fresh.length) {
      await tx.meetingParticipant.createMany({ data: fresh.map((x) => ({ tenantId: p.tenantId, meetingId, kind: x.kind, refId: x.id })) });
    }
    await this.syncShares(tx, meetingId, ownerId);
    // Newly invited users hear about it; the host and whoever is sending the invites already know.
    const invitees = fresh.filter((x) => x.kind === 'USER' && x.id !== ownerId && x.id !== p.userId).map((x) => x.id);
    if (invitees.length) {
      const [by, m] = await Promise.all([
        tx.user.findUnique({ where: { id: p.userId }, select: { name: true } }),
        tx.meeting.findUnique({ where: { id: meetingId }, select: { startsAt: true, location: true } }),
      ]);
      const at = m ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(m.startsAt) : '';
      await this.notifications.notify(tx, p.tenantId, invitees, {
        kind: 'INVITED', title: `${by?.name ?? 'Someone'} invited you to a meeting: ${title}`, body: [at, m?.location].filter(Boolean).join(' · '),
        module: 'MEETING', recordId: meetingId,
      });
    }
  }

  /**
   * Users invited to a meeting can open it: each gets a read share on the meeting (kept in step with the list,
   * leaving out the host, who owns it). Shares someone added by hand with edit access are left alone.
   */
  private async syncShares(tx: Tx, meetingId: string, ownerId: string): Promise<void> {
    const p = RequestContext.principal();
    const invited = (await tx.meetingParticipant.findMany({ where: { meetingId, kind: 'USER' }, select: { refId: true } }))
      .map((r) => r.refId).filter((id) => id !== ownerId);
    await tx.recordShare.deleteMany({ where: { module: 'MEETING', recordId: meetingId, access: 'READ', userId: { notIn: invited } } });
    const shared = new Set((await tx.recordShare.findMany({ where: { module: 'MEETING', recordId: meetingId, userId: { in: invited } }, select: { userId: true } }))
      .map((s) => s.userId));
    const add = invited.filter((id) => !shared.has(id));
    if (add.length) {
      await tx.recordShare.createMany({
        data: add.map((userId) => ({ tenantId: p.tenantId, module: 'MEETING', recordId: meetingId, userId, access: 'READ' as const, createdBy: p.userId })),
      });
    }
  }
}

/** A meeting's participants with their names and email addresses, users first. */
export async function participantsOf(tx: Tx, meetingId: string): Promise<Participant[]> {
  const rows = await tx.meetingParticipant.findMany({ where: { meetingId }, orderBy: { createdAt: 'asc' } });
  const ids = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.refId);
  const [users, contacts, leads] = await Promise.all([
    tx.user.findMany({ where: { id: { in: ids('USER') } }, select: { id: true, name: true, email: true } }),
    tx.contact.findMany({ where: { id: { in: ids('CONTACT') } }, select: { id: true, name: true, email: true } }),
    tx.lead.findMany({ where: { id: { in: ids('LEAD') } }, select: { id: true, name: true, email: true } }),
  ]);
  const byId = new Map<string, Row>([...users, ...contacts, ...leads].map((r) => [r.id, r]));
  const order = { USER: 0, CONTACT: 1, LEAD: 2 } as const;
  return rows
    .map((r) => {
      const who = byId.get(r.refId);
      return { kind: r.kind as Participant['kind'], id: r.refId, name: String(who?.name ?? 'Removed'), email: (who?.email as string | null) ?? null };
    })
    .sort((a, b) => order[a.kind] - order[b.kind]);
}
