import { Injectable, type OnModuleInit } from '@nestjs/common';
import { RequestContext } from '../../core/context/request-context';
import type { Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { moduleDef, type WriteContext } from '../../core/records/module-def';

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
const OTHER_LINKS = ['contactId', 'accountId', 'dealId', 'quoteId', 'salesOrderId', 'invoiceId', 'purchaseOrderId', 'vendorId'];

export interface ParticipantInput { kind: 'USER' | 'CONTACT' | 'LEAD'; id: string }
export interface Participant { kind: 'USER' | 'CONTACT' | 'LEAD'; id: string; name: string; email: string | null }

/**
 * Rules shared by tasks and meetings:
 * - A lead is not yet a customer, so a lead's activity links to nothing else (converting the lead moves it to the
 *   contact, account and deal).
 * - Linking a deal, quote, order or invoice also links its account, so the account's Activities tab shows it.
 */
async function links(ctx: WriteContext): Promise<void> {
  const { tx } = ctx;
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

/** Derived fields and rules of tasks and meetings, and a meeting's participants. */
@Injectable()
export class ActivityHooks implements OnModuleInit {
  onModuleInit(): void {
    moduleDef('TASK')!.hooks = {
      beforeWrite: async (ctx) => {
        await links(ctx);
        // Completed: stamped when the status becomes Completed, cleared when it moves back.
        if ('status' in ctx.data && ctx.data.status !== ctx.existing?.status) {
          ctx.data.completedAt = ctx.data.status === 'Completed' ? new Date() : null;
        }
      },
    };

    moduleDef('MEETING')!.hooks = {
      beforeWrite: async (ctx) => {
        await links(ctx);
        const starts = merged(ctx, 'startsAt') as Date | undefined;
        const ends = merged(ctx, 'endsAt') as Date | undefined;
        if (starts && ends && ends.getTime() < starts.getTime()) throw invalid('endsAt', 'The meeting ends before it starts');
      },
      afterWrite: async (ctx) => {
        const list = ctx.input.participants as ParticipantInput[] | undefined;
        if (list) await this.setParticipants(ctx.tx, ctx.id, list, merged(ctx, 'ownerId') as string);
        else if (ctx.mode === 'update' && 'ownerId' in ctx.data) await this.syncShares(ctx.tx, ctx.id, ctx.data.ownerId as string);
      },
      detail: async (tx, row) => ({ participants: await participantsOf(tx, row.id as string) }),
    };
  }

  /** Replace a meeting's participants. Contacts and leads must exist; users must be active. */
  private async setParticipants(tx: Tx, meetingId: string, list: ParticipantInput[], ownerId: string): Promise<void> {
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
