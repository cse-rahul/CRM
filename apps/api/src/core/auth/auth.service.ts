import { Injectable } from '@nestjs/common';
import type { OrgSettings, User } from '@prisma/client';
import { RequestContext, type Principal } from '../context/request-context';
import { logoUrl } from '../../modules/org/branding';
import {
  decryptSecret, dummyPasswordHash, encryptSecret, hashPassword, sha256, verifyPassword,
} from '../crypto/crypto';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../crypto/totp';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { ipInCidr } from '../net/ip';
import {
  API_KEY_PREFIX, newOpaqueToken, signAccessToken, tenantOfOpaqueToken, verifyAccessToken,
} from './tokens';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  /** Seconds until the refresh token expires. */
  refreshExpiresIn: number;
  tokenType: 'Bearer';
}

const invalidCredentials = () => AppError.unauthorized('INVALID_CREDENTIALS', 'Email or password is wrong');

@Injectable()
export class AuthService {
  constructor(private readonly db: DatabaseService) {}

  // ───────────── Login ─────────────

  /**
   * Users in one organisation sign in with email and password alone. Someone whose email is in several
   * organisations gets CHOOSE_WORKSPACE (listing only those where the password matched) and signs in again
   * with the workspace chosen.
   */
  async login(input: { tenant?: string; email: string; password: string; totp?: string }): Promise<TokenPair> {
    if (!input.tenant) return this.login({ ...input, tenant: await this.workspaceFor(input.email, input.password) });
    const tenant = await this.db.findTenantBySlug(input.tenant);
    if (!tenant) {
      await verifyPassword(input.password, await dummyPasswordHash());
      throw invalidCredentials();
    }
    const email = input.email.trim().toLowerCase();
    const ctx = RequestContext.require();

    // The outcome is decided inside the transaction, but failures must still commit their
    // counters and LoginAttempt rows, so errors are returned rather than thrown from inside.
    const result = await this.db.tx(async (tx) => {
      const settings = await this.settings(tx, tenant.id);
      await this.assertIpAllowed(tx, settings, ctx.ip);
      const user = await tx.user.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email } } });

      const fail = async (reason: string, error: AppError) => {
        await tx.loginAttempt.create({
          data: { tenantId: tenant.id, email, userId: user?.id, success: false, reason, ip: ctx.ip, userAgent: ctx.userAgent },
        });
        return { error };
      };

      if (!user || !user.passwordHash || user.status !== 'ACTIVE') {
        await verifyPassword(input.password, await dummyPasswordHash());
        return fail(user ? `STATUS_${user.status}` : 'UNKNOWN_EMAIL', invalidCredentials());
      }
      if (user.lockedUntil && user.lockedUntil > new Date()) {
        return fail('LOCKED', AppError.unauthorized('ACCOUNT_LOCKED', `Too many failed attempts. Try again after ${user.lockedUntil.toISOString()}`));
      }

      const passwordOk = await verifyPassword(input.password, user.passwordHash);
      let totpOk = true;
      if (passwordOk && user.totpEnabled) {
        if (!input.totp) return { error: AppError.unauthorized('TOTP_REQUIRED', 'Enter the 6-digit code from your authenticator app') };
        totpOk = verifyTotp(decryptSecret(user.totpSecretEnc!), input.totp);
      }

      if (!passwordOk || !totpOk) {
        const failures = user.failedLoginCount + 1;
        const lock = failures >= settings.lockoutThreshold;
        await tx.user.update({
          where: { id: user.id },
          data: lock
            ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + settings.lockoutMinutes * 60_000) }
            : { failedLoginCount: failures },
        });
        return fail(passwordOk ? 'BAD_TOTP' : 'BAD_PASSWORD', passwordOk ? AppError.unauthorized('INVALID_TOTP', 'The code is wrong or expired') : invalidCredentials());
      }

      await tx.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
      await tx.loginAttempt.create({ data: { tenantId: tenant.id, email, userId: user.id, success: true, ip: ctx.ip, userAgent: ctx.userAgent } });
      return { tokens: await this.openSession(tx, user, settings) };
    }, { tenantId: tenant.id });

    if ('error' in result) throw result.error;
    return result.tokens;
  }

  private async workspaceFor(email: string, password: string): Promise<string> {
    const users = await this.usersByEmail(email);
    if (users.length === 1) return (await this.db.client.tenant.findUniqueOrThrow({ where: { id: users[0]!.tenantId } })).slug;
    const matches: { slug: string; name: string }[] = [];
    for (const u of users) {
      const row = await this.db.tx((tx) => tx.user.findUnique({ where: { id: u.userId } }), { tenantId: u.tenantId });
      if (row?.passwordHash && await verifyPassword(password, row.passwordHash)) {
        const t = await this.db.client.tenant.findUniqueOrThrow({ where: { id: u.tenantId } });
        matches.push({ slug: t.slug, name: t.name });
      }
    }
    if (!users.length) await verifyPassword(password, await dummyPasswordHash());
    if (matches.length === 1) return matches[0]!.slug;
    if (matches.length > 1) throw AppError.conflict('CHOOSE_WORKSPACE', 'You belong to more than one organisation. Choose one', { workspaces: matches });
    throw invalidCredentials();
  }

  /** Active users with this email, across organisations (a SECURITY DEFINER function: row-level security hides other tenants). */
  usersByEmail(email: string) {
    return this.db.client.$queryRaw<{ tenantId: string; userId: string }[]>`SELECT * FROM auth_users_by_email(${email.trim().toLowerCase()})`;
  }

  /** Invited users (no password yet) with this email, across organisations: a provider sign-in with it accepts the invitation. */
  invitedByEmail(email: string) {
    return this.db.client.$queryRaw<{ tenantId: string; userId: string }[]>`SELECT * FROM auth_invited_by_email(${email.trim().toLowerCase()})`;
  }

  usersByIdentity(provider: string, subject: string) {
    return this.db.client.$queryRaw<{ tenantId: string; userId: string }[]>`SELECT * FROM auth_users_by_identity(${provider}, ${subject})`;
  }

  /** Open a session for a user proved some other way (Google / Microsoft / Zoho, or a fresh sign-up). */
  async sessionFor(tenantId: string, userId: string, how: string): Promise<TokenPair> {
    const ctx = RequestContext.get();
    return this.db.tx(async (tx) => {
      const settings = await this.settings(tx, tenantId);
      await this.assertIpAllowed(tx, settings, ctx?.ip);
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (user.status !== 'ACTIVE') throw AppError.unauthorized('USER_DISABLED', 'This user cannot sign in');
      if (settings.require2fa && !user.totpEnabled) {
        // Organisations that require 2FA keep their password + code sign-in.
        throw AppError.unauthorized('TOTP_REQUIRED', 'Your organisation requires a password and authenticator code');
      }
      await tx.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
      await tx.loginAttempt.create({ data: { tenantId, email: user.email, userId: user.id, success: true, reason: how, ip: ctx?.ip, userAgent: ctx?.userAgent } });
      return this.openSession(tx, user, settings);
    }, { tenantId });
  }

  private async openSession(tx: Tx, user: User, settings: OrgSettings): Promise<TokenPair> {
    await assertTenantActive(tx, user.tenantId);
    const ctx = RequestContext.get();
    const { token, hash } = newOpaqueToken(user.tenantId);
    const session = await tx.userSession.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        refreshTokenHash: hash,
        ip: ctx?.ip,
        userAgent: ctx?.userAgent?.slice(0, 500),
        expiresAt: new Date(Date.now() + settings.refreshTokenDays * 86_400_000),
      },
    });
    return this.pair(user, session.id, token, settings);
  }

  private pair(user: User, sessionId: string, refreshToken: string, settings: OrgSettings): TokenPair {
    return {
      accessToken: signAccessToken({ sub: user.id, tid: user.tenantId, sid: sessionId }, settings.accessTokenMinutes),
      refreshToken,
      expiresIn: settings.accessTokenMinutes * 60,
      refreshExpiresIn: settings.refreshTokenDays * 86_400,
      tokenType: 'Bearer',
    };
  }

  // ───────────── Refresh with rotation ─────────────

  /**
   * Each refresh returns a new refresh token and retires the old one. Presenting a retired token means it
   * was copied: the whole session is revoked, logging out both the thief and the user.
   */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const tenantId = tenantOfOpaqueToken(refreshToken);
    if (!tenantId) throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Session expired, please log in again');
    const hash = sha256(refreshToken);

    const result = await this.db.tx(async (tx) => {
      const session = await tx.userSession.findUnique({ where: { refreshTokenHash: hash }, include: { user: true } });
      if (!session) {
        const reused = await tx.userSession.findUnique({ where: { previousHash: hash } });
        if (reused && !reused.revokedAt) {
          await tx.userSession.update({ where: { id: reused.id }, data: { revokedAt: new Date(), revokeReason: 'REFRESH_TOKEN_REUSED' } });
          return { error: AppError.unauthorized('REFRESH_TOKEN_REUSED', 'This session was ended for safety. Please log in again') };
        }
        return { error: AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Session expired, please log in again') };
      }
      if (session.revokedAt || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') {
        return { error: AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Session expired, please log in again') };
      }
      await assertTenantActive(tx, tenantId);
      const settings = await this.settings(tx, tenantId);
      await this.assertIpAllowed(tx, settings, RequestContext.get()?.ip);
      const next = newOpaqueToken(tenantId);
      await tx.userSession.update({
        where: { id: session.id },
        data: { refreshTokenHash: next.hash, previousHash: hash, lastUsedAt: new Date() },
      });
      return { tokens: this.pair(session.user, session.id, next.token, settings) };
    }, { tenantId });

    if ('error' in result) throw result.error;
    return result.tokens;
  }

  async logout(): Promise<void> {
    const p = RequestContext.principal();
    if (!p.sessionId) return;
    await this.db.tx((tx) =>
      tx.userSession.updateMany({ where: { id: p.sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'LOGOUT' } }),
    );
  }

  // ───────────── Authenticating requests (layer 1) ─────────────

  async principalFromAccessToken(token: string): Promise<Principal> {
    const claims = verifyAccessToken(token);
    if (!claims) throw AppError.unauthorized('INVALID_TOKEN', 'Your session has expired');
    return this.db.tx(async (tx) => {
      const session = await tx.userSession.findUnique({ where: { id: claims.sid } });
      if (!session || session.revokedAt || session.userId !== claims.sub) throw AppError.unauthorized('INVALID_TOKEN', 'Your session has ended');
      return this.loadPrincipal(tx, claims.tid, claims.sub, 'USER', session.id);
    }, { tenantId: claims.tid });
  }

  async principalFromApiKey(key: string): Promise<Principal> {
    const tenantId = tenantOfOpaqueToken(key, API_KEY_PREFIX);
    if (!tenantId) throw AppError.unauthorized('INVALID_API_KEY', 'API key is not valid');
    return this.db.tx(async (tx) => {
      const row = await tx.apiKey.findUnique({ where: { keyHash: sha256(key) } });
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) throw AppError.unauthorized('INVALID_API_KEY', 'API key is not valid');
      await tx.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
      return this.loadPrincipal(tx, tenantId, row.userId, 'API_KEY');
    }, { tenantId });
  }

  private async loadPrincipal(tx: Tx, tenantId: string, userId: string, actorType: Principal['actorType'], sessionId?: string): Promise<Principal> {
    const user = await tx.user.findUnique({ where: { id: userId }, include: { role: true, profile: true } });
    if (!user || user.status !== 'ACTIVE') throw AppError.unauthorized('USER_DISABLED', 'This user cannot sign in');
    // A suspended organisation is out at once, sessions already open included.
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { status: true, plan: true, trialEndsAt: true, subscriptionEndsAt: true } });
    if (tenant.status !== 'ACTIVE') throw tenantSuspended();
    await this.assertIpAllowed(tx, await this.settings(tx, tenantId), RequestContext.get()?.ip);
    return {
      subscriptionExpired: subscriptionExpired(tenant),
      tenantId,
      userId,
      actorType,
      sessionId,
      profileId: user.profileId,
      rolePath: user.role.path,
      shareWithPeers: user.role.shareWithPeers,
      systemPermissions: user.profile.systemPermissions,
    };
  }

  private async settings(tx: Tx, tenantId: string): Promise<OrgSettings> {
    const s = await tx.orgSettings.findUnique({ where: { tenantId } });
    if (!s) throw new Error(`OrgSettings missing for tenant ${tenantId}`);
    return s;
  }

  private async assertIpAllowed(tx: Tx, settings: OrgSettings, ip: string | undefined): Promise<void> {
    if (!settings.ipAllowlistEnabled) return;
    const entries = await tx.ipAllowlistEntry.findMany({ select: { cidr: true } });
    if (!ip || !entries.some((e) => ipInCidr(ip, e.cidr))) {
      throw AppError.forbidden('IP_NOT_ALLOWED', 'Access from this network is not allowed');
    }
  }

  // ───────────── Me, password and 2FA ─────────────

  me() {
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      const u = await tx.user.findUniqueOrThrow({
        where: { id: p.userId },
        include: { role: { select: { id: true, name: true, path: true } }, profile: { select: { id: true, name: true } } },
      });
      // What the UI may offer. The server still checks every request; this only hides what it would refuse.
      const [mods, fields, buttonRules] = await Promise.all([
        tx.profileModulePermission.findMany({ where: { profileId: p.profileId } }),
        tx.profileFieldPermission.findMany({ where: { profileId: p.profileId } }),
        tx.buttonRule.findMany({ select: { module: true, button: true, everyone: true, profileIds: true } }),
      ]);
      // Buttons the organisation turned off for this person (Settings → Buttons), as MODULE:button.
      const buttonsOff = buttonRules.filter((r) => r.everyone || r.profileIds.includes(p.profileId)).map((r) => `${r.module}:${r.button}`);
      const modules = Object.fromEntries(mods.map((m) => [m.module, {
        view: m.canView, create: m.canCreate, edit: m.canEdit, delete: m.canDelete, import: m.canImport, export: m.canExport,
      }]));
      const fieldAccess: Record<string, Record<string, string>> = {};
      for (const fp of fields) (fieldAccess[fp.module] ??= {})[fp.field] = fp.access;
      return {
        id: u.id, email: u.email, name: u.name, totpEnabled: u.totpEnabled, emailVerified: !!u.emailVerifiedAt,
        tenant: await tx.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { id: true, slug: true, name: true, plan: true, trialEndsAt: true, seats: true, subscriptionEndsAt: true, logoUpdatedAt: true } })
          .then(({ logoUpdatedAt, ...t }) => ({ ...t, logoUrl: logoUrl({ id: t.id, logoUpdatedAt }), subscriptionExpired: subscriptionExpired(t) })),
        role: u.role, profile: u.profile, systemPermissions: p.systemPermissions, actorType: p.actorType,
        modules, fieldAccess, buttonsOff,
      };
    });
  }

  async changePassword(current: string, next: string): Promise<void> {
    const p = RequestContext.principal();
    await this.db.tx(async (tx) => {
      const settings = await this.settings(tx, p.tenantId);
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId } });
      if (!user.passwordHash || !(await verifyPassword(current, user.passwordHash))) {
        throw AppError.badRequest('WRONG_PASSWORD', 'Your current password is wrong');
      }
      await assertPasswordStrength(next, settings.passwordMinLength);
      const history = await tx.passwordHistory.findMany({
        where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: settings.passwordHistoryCount,
      });
      for (const old of [user.passwordHash, ...history.map((h) => h.passwordHash)]) {
        if (await verifyPassword(next, old)) {
          throw AppError.badRequest('PASSWORD_REUSED', `Choose a password you have not used in your last ${settings.passwordHistoryCount} changes`);
        }
      }
      await tx.passwordHistory.create({ data: { tenantId: p.tenantId, userId: user.id, passwordHash: user.passwordHash } });
      await tx.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date() } });
      // Log out every other session.
      await tx.userSession.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: p.sessionId } },
        data: { revokedAt: new Date(), revokeReason: 'PASSWORD_CHANGED' },
      });
    });
  }

  async setupTotp(): Promise<{ secret: string; otpauthUrl: string }> {
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId } });
      if (user.totpEnabled) throw AppError.conflict('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already on');
      const secret = generateTotpSecret();
      await tx.user.update({ where: { id: user.id }, data: { totpSecretEnc: encryptSecret(secret) } });
      return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
    });
  }

  async enableTotp(code: string): Promise<void> {
    await this.withTotpCheck(code, { totpEnabled: true }, false);
  }

  async disableTotp(code: string): Promise<void> {
    await this.withTotpCheck(code, { totpEnabled: false, totpSecretEnc: null }, true);
  }

  private async withTotpCheck(code: string, data: { totpEnabled: boolean; totpSecretEnc?: null }, mustBeEnabled: boolean) {
    const p = RequestContext.principal();
    await this.db.tx(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId } });
      if (!user.totpSecretEnc || user.totpEnabled !== mustBeEnabled) {
        throw AppError.conflict('TOTP_STATE', mustBeEnabled ? 'Two-factor authentication is not on' : 'Start 2FA setup first');
      }
      if (!verifyTotp(decryptSecret(user.totpSecretEnc), code)) throw AppError.badRequest('INVALID_TOTP', 'The code is wrong or expired');
      await tx.user.update({ where: { id: user.id }, data });
    });
  }

  // ───────────── API keys ─────────────

  async createApiKey(name: string, expiresAt?: Date): Promise<{ id: string; key: string; prefix: string }> {
    const p = RequestContext.principal();
    const { token, hash } = newOpaqueToken(p.tenantId, API_KEY_PREFIX);
    const prefix = token.slice(0, 12);
    const row = await this.db.tx((tx) =>
      tx.apiKey.create({ data: { tenantId: p.tenantId, userId: p.userId, name, prefix, keyHash: hash, expiresAt } }),
    );
    return { id: row.id, key: token, prefix };
  }

  listApiKeys() {
    const p = RequestContext.principal();
    return this.db.tx((tx) =>
      tx.apiKey.findMany({
        where: { userId: p.userId },
        select: { id: true, name: true, prefix: true, expiresAt: true, revokedAt: true, lastUsedAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  async revokeApiKey(id: string): Promise<void> {
    const p = RequestContext.principal();
    const { count } = await this.db.tx((tx) =>
      tx.apiKey.updateMany({ where: { id, userId: p.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    );
    if (!count) throw AppError.notFound();
  }
}

export async function assertPasswordStrength(password: string, minLength: number): Promise<void> {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (password.length < minLength || classes < 3) {
    throw AppError.badRequest(
      'WEAK_PASSWORD',
      `Use at least ${minLength} characters with three of: lowercase, uppercase, digit, symbol`,
    );
  }
}

/** Whether an organisation's trial (TRIAL plan) or paid subscription has ended. No end date means it has not. */
export function subscriptionExpired(t: { plan: string; trialEndsAt: Date | null; subscriptionEndsAt: Date | null }, now = new Date()): boolean {
  const end = t.plan === 'TRIAL' ? t.trialEndsAt : t.subscriptionEndsAt;
  return !!end && end.getTime() < now.getTime();
}

const tenantSuspended = () => AppError.unauthorized('TENANT_SUSPENDED', 'This organisation has been suspended. Contact Nimit360 support');

/** Nimit360 can suspend an organisation from its portal: no one in it signs in, refreshes or uses a session until it is reactivated. */
async function assertTenantActive(tx: Tx, tenantId: string): Promise<void> {
  const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  if (t?.status !== 'ACTIVE') throw tenantSuspended();
}
