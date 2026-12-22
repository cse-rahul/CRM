import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { RequireSystemPermission } from '../../core/access/decorators';
import { enabledProviders, signTicket } from '../../core/auth/oauth';
import { config } from '../../config';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { MailService, simpleMail } from '../../core/mail/mail.service';
import { ZodPipe, zUuid } from '../../core/validation/zod';

/** Records a user can own, by table: handed to someone else when the user leaves. */
const OWNED = [
  ['lead', 'Leads'], ['contact', 'Contacts'], ['account', 'Accounts'], ['deal', 'Deals'], ['product', 'Products'],
  ['quote', 'Quotes'], ['salesOrder', 'Sales orders'], ['invoice', 'Invoices'], ['vendor', 'Vendors'],
  ['purchaseOrder', 'Purchase orders'], ['asset', 'Serial numbers'],
] as const;
type OwnedDelegate = { count(a: { where: object }): Promise<number>; updateMany(a: { where: object; data: object }): Promise<{ count: number }> };

/** Users holding a licence: active ones, and invited ones who have not accepted yet. */
const LICENSED = ['ACTIVE', 'INVITED'] as const;
const INVITE_MINUTES = 7 * 24 * 60;

const PLAN_LABEL: Record<string, string> = { TRIAL: 'Free trial', STARTER: 'Starter', GROWTH: 'Growth', ENTERPRISE: 'Enterprise' };

/**
 * The organisation's own subscription to this product (plan, licences, dates) and the users who take its
 * licences. This is the customer-of-the-platform side, not the licences the organisation sells.
 */
@Injectable()
export class OrgService {
  constructor(private readonly db: DatabaseService, private readonly mail: MailService) {}

  private tenantId() {
    return RequestContext.principal().tenantId;
  }

  async subscription() {
    return this.db.tx(async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: this.tenantId() } });
      const byStatus = await tx.user.groupBy({ by: ['status'], _count: { _all: true } });
      const n = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
      const used = n('ACTIVE') + n('INVITED');
      const trial = t.plan === 'TRIAL';
      const endsAt = trial ? t.trialEndsAt : t.subscriptionEndsAt;
      const daysLeft = endsAt ? Math.ceil((endsAt.getTime() - Date.now()) / 86_400_000) : null;
      return {
        organisation: { id: t.id, name: t.name, slug: t.slug, createdAt: t.createdAt },
        plan: t.plan, planLabel: PLAN_LABEL[t.plan] ?? t.plan, isTrial: trial,
        status: t.status === 'SUSPENDED' ? 'Suspended' : daysLeft !== null && daysLeft < 0 ? 'Expired' : trial ? 'Trial' : 'Active',
        startsAt: trial ? t.createdAt : t.subscriptionStartsAt ?? t.createdAt,
        endsAt, trialEndsAt: t.trialEndsAt, daysLeft,
        licences: { total: t.seats, used, available: Math.max(0, t.seats - used), active: n('ACTIVE'), invited: n('INVITED'), inactive: n('DISABLED') },
      };
    });
  }

  /** Serialise seat changes per organisation so two invitations cannot take the last licence. */
  private async lockSeats(tx: Tx) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`seats:${this.tenantId()}`}))`;
  }

  private async assertFreeLicence(tx: Tx) {
    await this.lockSeats(tx);
    const t = await tx.tenant.findUniqueOrThrow({ where: { id: this.tenantId() }, select: { seats: true } });
    const used = await tx.user.count({ where: { status: { in: [...LICENSED] } } });
    if (used >= t.seats) {
      throw AppError.conflict('NO_FREE_LICENCE', `All ${t.seats} licences are in use. Deactivate a user to free one, or buy more licences`, { total: t.seats, used });
    }
  }

  async users() {
    return this.db.tx((tx) => tx.user.findMany({
      select: {
        id: true, name: true, email: true, status: true, totpEnabled: true, lastLoginAt: true, createdAt: true, emailVerifiedAt: true,
        role: { select: { id: true, name: true } }, profile: { select: { id: true, name: true } },
      },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    }));
  }

  private async assertRoleAndProfile(tx: Tx, roleId?: string, profileId?: string) {
    if (roleId && !(await tx.role.count({ where: { id: roleId } }))) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown role', [{ path: 'roleId', message: 'Unknown role' }]);
    if (profileId && !(await tx.profile.count({ where: { id: profileId } }))) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown profile', [{ path: 'profileId', message: 'Unknown profile' }]);
  }

  async invite(body: InviteBody) {
    const user = await this.db.tx(async (tx) => {
      await this.assertRoleAndProfile(tx, body.roleId, body.profileId);
      if (await tx.user.count({ where: { email: body.email } })) {
        throw AppError.conflict('EMAIL_TAKEN', 'Someone in this organisation already uses that email', { field: 'email' });
      }
      await this.assertFreeLicence(tx);
      return tx.user.create({
        data: { tenantId: this.tenantId(), email: body.email, name: body.name, status: 'INVITED', roleId: body.roleId, profileId: body.profileId },
        select: { id: true, name: true, email: true, status: true },
      });
    });
    await this.sendInvite(user.id);
    return user;
  }

  /** The invitation: a link to choose a password, which also activates the user. */
  async sendInvite(userId: string) {
    const { user, tenant, inviter, settings } = await this.db.tx(async (tx) => ({
      user: await tx.user.findUniqueOrThrow({ where: { id: userId } }),
      tenant: await tx.tenant.findUniqueOrThrow({ where: { id: this.tenantId() } }),
      inviter: await tx.user.findUnique({ where: { id: RequestContext.principal().userId ?? '' }, select: { name: true } }),
      settings: await tx.orgSettings.findUnique({ where: { tenantId: this.tenantId() }, select: { require2fa: true } }),
    }));
    if (user.status !== 'INVITED') throw AppError.conflict('NOT_INVITED', 'This user has already joined');
    const token = signTicket('reset', { tid: tenant.id, uid: user.id, pwd: user.passwordChangedAt?.getTime() ?? 0 }, INVITE_MINUTES);
    await this.mail.send(simpleMail(user.email, `${inviter?.name ?? 'Your administrator'} invited you to ${tenant.name}`, `Join ${tenant.name}`, [
      `${inviter?.name ?? 'Your administrator'} added you to ${tenant.name}. Choose a password to sign in.`,
      // Without required 2FA, a provider sign-in with this email accepts the invitation too.
      ...(() => {
        const providers = settings?.require2fa ? [] : enabledProviders().map((x) => x.label);
        return providers.length ? [`Or use Continue with ${providers.join(' / ')} on the sign-in page, with ${user.email}.`] : [];
      })(),
      'The link works for 7 days.',
    ], { label: 'Accept invitation', url: `${config().WEB_URL}/reset-password?invite=1&token=${encodeURIComponent(token)}` }));
  }

  async update(id: string, body: UpdateBody) {
    return this.db.tx(async (tx) => {
      await this.assertRoleAndProfile(tx, body.roleId, body.profileId);
      await tx.user.findUniqueOrThrow({ where: { id } }).catch(() => { throw AppError.notFound('User not found'); });
      return tx.user.update({ where: { id }, data: body, select: { id: true, name: true, email: true, status: true } });
    });
  }

  /** How many records the user owns, per module: shown before deactivating so they can be handed over. */
  async ownership(id: string) {
    return this.db.tx(async (tx) => {
      const out: { module: string; label: string; count: number }[] = [];
      for (const [delegate, label] of OWNED) {
        const count = await (tx as unknown as Record<string, OwnedDelegate>)[delegate]!.count({ where: { ownerId: id, deletedAt: null } });
        if (count) out.push({ module: delegate, label, count });
      }
      return { total: out.reduce((a, o) => a + o.count, 0), modules: out };
    });
  }

  /**
   * Someone left: they can no longer sign in, their sessions and API keys end, their licence becomes free,
   * and (when asked) everything they own moves to a colleague.
   */
  async deactivate(id: string, body: DeactivateBody) {
    if (id === RequestContext.principal().userId) throw AppError.conflict('CANNOT_DEACTIVATE_SELF', 'You cannot deactivate yourself');
    return this.db.tx(async (tx) => {
      const user = await tx.user.findUnique({ where: { id } });
      if (!user) throw AppError.notFound('User not found');
      if (user.status === 'DISABLED') throw AppError.conflict('ALREADY_INACTIVE', `${user.name} is already inactive`);
      let transferred = 0;
      if (body.transferTo) {
        if (body.transferTo === id) throw AppError.badRequest('VALIDATION_FAILED', 'Choose someone else', [{ path: 'transferTo', message: 'Choose someone else' }]);
        const to = await tx.user.findUnique({ where: { id: body.transferTo } });
        if (!to || to.status !== 'ACTIVE') throw AppError.badRequest('VALIDATION_FAILED', 'Records can go only to an active user', [{ path: 'transferTo', message: 'Not an active user' }]);
        for (const [delegate] of OWNED) {
          const r = await (tx as unknown as Record<string, OwnedDelegate>)[delegate]!.updateMany({ where: { ownerId: id }, data: { ownerId: to.id } });
          transferred += r.count;
        }
      }
      const now = new Date();
      await tx.user.update({ where: { id }, data: { status: 'DISABLED' } });
      await tx.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now, revokeReason: 'USER_DEACTIVATED' } });
      await tx.apiKey.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      return { id, status: 'DISABLED', transferred };
    });
  }

  /** Bring a user back; takes a free licence. Someone who never joined gets a fresh invitation. */
  async activate(id: string) {
    const result = await this.db.tx(async (tx) => {
      const user = await tx.user.findUnique({ where: { id }, include: { identities: { select: { id: true } } } });
      if (!user) throw AppError.notFound('User not found');
      if (user.status !== 'DISABLED') throw AppError.conflict('ALREADY_ACTIVE', `${user.name} already has a licence`);
      await this.assertFreeLicence(tx);
      const status = user.passwordHash || user.identities.length ? 'ACTIVE' : 'INVITED';
      await tx.user.update({ where: { id }, data: { status, failedLoginCount: 0, lockedUntil: null } });
      return { id, status };
    });
    if (result.status === 'INVITED') await this.sendInvite(id);
    return result;
  }
}

const InviteBody = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(254),
  roleId: zUuid,
  profileId: zUuid,
}).strict();
type InviteBody = z.infer<typeof InviteBody>;
const UpdateBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  roleId: zUuid.optional(),
  profileId: zUuid.optional(),
}).strict();
type UpdateBody = z.infer<typeof UpdateBody>;
const DeactivateBody = z.object({ transferTo: zUuid.optional() }).strict();
type DeactivateBody = z.infer<typeof DeactivateBody>;

@Controller('admin')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  @Get('subscription')
  @RequireSystemPermission('users.manage')
  subscription() { return this.org.subscription(); }

  @Get('users')
  @RequireSystemPermission('users.manage')
  users() { return this.org.users(); }

  @Post('users')
  @RequireSystemPermission('users.manage')
  invite(@Body(new ZodPipe(InviteBody)) body: InviteBody) { return this.org.invite(body); }

  @Patch('users/:id')
  @RequireSystemPermission('users.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateBody)) body: UpdateBody) { return this.org.update(id, body); }

  @Get('users/:id/ownership')
  @RequireSystemPermission('users.manage')
  ownership(@Param('id', ParseUUIDPipe) id: string) { return this.org.ownership(id); }

  @Post('users/:id/deactivate')
  @HttpCode(200)
  @RequireSystemPermission('users.manage')
  deactivate(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DeactivateBody)) body: DeactivateBody) { return this.org.deactivate(id, body); }

  @Post('users/:id/activate')
  @HttpCode(200)
  @RequireSystemPermission('users.manage')
  activate(@Param('id', ParseUUIDPipe) id: string) { return this.org.activate(id); }

  @Post('users/:id/resend-invite')
  @HttpCode(204)
  @RequireSystemPermission('users.manage')
  async resend(@Param('id', ParseUUIDPipe) id: string) { await this.org.sendInvite(id); }
}
