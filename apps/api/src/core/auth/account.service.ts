import { randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { createUser, provisionTenant } from '../../seed/provision';
import { Public } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { hashPassword } from '../crypto/crypto';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { MailService, simpleMail } from '../mail/mail.service';
import { ZodPipe } from '../validation/zod';
import { assertPasswordStrength, AuthService, type TokenPair } from './auth.service';
import { enabledProviders, finishOAuth, signTicket, startOAuth, verifyTicket, type ProviderProfile } from './oauth';

/** Hand-off from a provider sign-in to the sign-up form: the verified email and the linked account. */
interface SignupTicket extends Record<string, unknown> { email: string; name: string; provider: string; subject: string }
/** Hand-off to the workspace picker after a provider sign-in matched several organisations. */
interface ChooseTicket extends Record<string, unknown> { provider: string; subject: string; email: string; users: { tenantId: string; userId: string }[] }

const MIN_PASSWORD = 10;

function slugify(name: string): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return base.length >= 3 ? base : `org-${base}`.replace(/-+$/, '');
}

/**
 * The self-service side of accounts: create an organisation, verify the email, reset a forgotten
 * password, and sign in or sign up with Google, Microsoft or Zoho.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly mail: MailService,
  ) {}

  providers() {
    return { providers: enabledProviders(), signupEnabled: config().SIGNUP_ENABLED, trialDays: config().TRIAL_DAYS };
  }

  // ─────────────── Sign-up ───────────────

  async signup(body: SignupBody): Promise<{ tokens: TokenPair; workspace: { slug: string; name: string } }> {
    const c = config();
    if (!c.SIGNUP_ENABLED) throw AppError.forbidden('SIGNUP_DISABLED', 'Sign-up is closed. Ask your administrator for an invitation');
    const fromProvider = body.ticket ? verifyTicket<SignupTicket>('signup', body.ticket) : null;
    const email = (fromProvider?.email ?? body.email ?? '').trim().toLowerCase();
    if (!email) throw AppError.badRequest('VALIDATION_FAILED', 'Email is required', [{ path: 'email', message: 'Email is required' }]);
    // Provider sign-ups may skip the password; they sign in with the provider.
    if (!fromProvider || body.password) {
      if (!body.password) throw AppError.badRequest('VALIDATION_FAILED', 'Choose a password', [{ path: 'password', message: 'Choose a password' }]);
      await assertPasswordStrength(body.password, MIN_PASSWORD);
    }
    await this.assertNewContact(email, body.phone);

    let slug = slugify(body.company);
    while (await this.db.client.tenant.findUnique({ where: { slug } })) slug = `${slugify(body.company).slice(0, 24)}-${randomBytes(2).toString('hex')}`;
    const tenant = await provisionTenant(this.db, slug, body.company.trim());
    await this.db.client.tenant.update({
      where: { id: tenant.tenantId },
      data: {
        plan: 'TRIAL', trialEndsAt: new Date(Date.now() + c.TRIAL_DAYS * 86_400_000),
        industry: body.industry, teamSize: body.teamSize, phone: body.phone, country: body.country ?? 'IN',
      },
    });
    const name = (body.name ?? fromProvider?.name ?? email.split('@')[0]!).trim();
    const user = await createUser(this.db, tenant.tenantId, {
      email, name, password: body.password ?? randomBytes(24).toString('base64url'),
      roleId: tenant.roles.ceo!, profileId: tenant.profiles.Administrator!,
    });
    await this.db.tx(async (tx) => {
      if (fromProvider) {
        await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date(), ...(body.password ? {} : { passwordHash: null }) } });
        await tx.userIdentity.create({
          data: { tenantId: tenant.tenantId, userId: user.id, provider: fromProvider.provider, subject: fromProvider.subject, email },
        });
      }
    }, { tenantId: tenant.tenantId });
    if (!fromProvider) await this.sendVerification(tenant.tenantId, user.id, email, name, body.company);
    const tokens = await this.auth.sessionFor(tenant.tenantId, user.id, fromProvider ? `SIGNUP_${fromProvider.provider.toUpperCase()}` : 'SIGNUP');
    return { tokens, workspace: { slug, name: body.company.trim() } };
  }

  /**
   * One organisation per person: the email may not belong to a user of any organisation, nor the mobile number to any
   * organisation (compared on its last 10 digits). Joining another organisation is by invitation instead.
   */
  private async assertNewContact(email: string, phone: string | undefined): Promise<void> {
    if (!phone || phone.replace(/\D/g, '').length < 10) {
      throw AppError.badRequest('VALIDATION_FAILED', 'Enter your mobile number', [{ path: 'phone', message: 'Enter a mobile number with at least 10 digits' }]);
    }
    const [row] = await this.db.client.$queryRaw<{ taken: string | null }[]>`SELECT signup_contact_taken(${email}, ${phone}) AS taken`;
    if (row?.taken === 'EMAIL') {
      const message = 'An organisation is already registered with this email. Sign in instead, or ask its administrator to invite you';
      throw AppError.conflict('EMAIL_TAKEN', message, [{ path: 'email', message }]);
    }
    if (row?.taken === 'PHONE') {
      const message = 'An organisation is already registered with this mobile number. Sign in instead, or use another number';
      throw AppError.conflict('MOBILE_TAKEN', message, [{ path: 'phone', message }]);
    }
  }

  private async sendVerification(tenantId: string, userId: string, email: string, name: string, company: string) {
    const token = signTicket('verify', { tid: tenantId, uid: userId, email }, 60 * 24 * 3);
    await this.mail.send(simpleMail(email, 'Confirm your email', `Welcome, ${name}`, [
      `You created ${company}. Confirm your email address to keep your account secure.`,
      'The link works for 3 days.',
    ], { label: 'Confirm email', url: `${config().WEB_URL}/verify-email?token=${encodeURIComponent(token)}` }));
  }

  async resendVerification() {
    const p = RequestContext.principal();
    const { user, tenant } = await this.db.tx(async (tx) => ({
      user: await tx.user.findUniqueOrThrow({ where: { id: p.userId } }),
      tenant: await tx.tenant.findUniqueOrThrow({ where: { id: p.tenantId } }),
    }));
    if (user.emailVerifiedAt) return;
    await this.sendVerification(p.tenantId, user.id, user.email, user.name, tenant.name);
  }

  async verifyEmail(token: string) {
    const t = verifyTicket<{ tid: string; uid: string; email: string }>('verify', token);
    await this.db.tx(async (tx) => {
      const u = await tx.user.findUnique({ where: { id: t.uid } });
      if (!u || u.email !== t.email) throw AppError.badRequest('INVALID_TICKET', 'This link is no longer valid');
      if (!u.emailVerifiedAt) await tx.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } });
    }, { tenantId: t.tid });
    return { verified: true };
  }

  // ─────────────── Forgotten password ───────────────

  /** Always answers the same way, so it cannot tell anyone which emails have accounts. */
  async forgotPassword(email: string): Promise<void> {
    for (const u of await this.auth.usersByEmail(email)) {
      const { user, tenant } = await this.db.tx(async (tx) => ({
        user: await tx.user.findUniqueOrThrow({ where: { id: u.userId } }),
        tenant: await tx.tenant.findUniqueOrThrow({ where: { id: u.tenantId } }),
      }), { tenantId: u.tenantId });
      // The link dies once the password changes, so it works only once.
      const token = signTicket('reset', { tid: u.tenantId, uid: u.userId, pwd: user.passwordChangedAt?.getTime() ?? 0 }, 60);
      await this.mail.send(simpleMail(user.email, `Reset your password for ${tenant.name}`, 'Reset your password', [
        `Someone asked to reset the password of ${user.email} in ${tenant.name}.`,
        'If it was you, choose a new password with the button below; the link works for 1 hour. Otherwise ignore this email.',
      ], { label: 'Choose a new password', url: `${config().WEB_URL}/reset-password?token=${encodeURIComponent(token)}` }));
    }
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const t = verifyTicket<{ tid: string; uid: string; pwd: number }>('reset', token);
    await this.db.tx(async (tx) => {
      const settings = await tx.orgSettings.findUniqueOrThrow({ where: { tenantId: t.tid } });
      await assertPasswordStrength(password, settings.passwordMinLength);
      const u = await tx.user.findUnique({ where: { id: t.uid } });
      // Invited users set their first password with the same kind of link, which also activates them.
      if (!u || (u.status !== 'ACTIVE' && u.status !== 'INVITED') || (u.passwordChangedAt?.getTime() ?? 0) !== t.pwd) {
        throw AppError.badRequest('INVALID_TICKET', 'This link has already been used or has expired. Ask for a new one');
      }
      await tx.user.update({
        where: { id: u.id },
        data: {
          status: 'ACTIVE', passwordHash: await hashPassword(password), passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null,
          emailVerifiedAt: u.emailVerifiedAt ?? new Date(),
        },
      });
      // Sign out everywhere: whoever knew the old password is out.
      await tx.userSession.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }, { tenantId: t.tid });
  }

  // ─────────────── Google / Microsoft / Zoho ───────────────

  /**
   * After the provider sends the person back: sign in when exactly one user matches (by linked account,
   * else by verified email, which then links it), offer a workspace choice when several do, or continue
   * to sign-up when none does. An invited user who has not chosen a password yet matches by email too:
   * signing in with that verified email accepts the invitation.
   */
  async oauthCallback(provider: string, params: URLSearchParams, cookie: string | undefined):
    Promise<{ tokens: TokenPair; next?: string } | { redirect: string }> {
    const web = config().WEB_URL;
    let result;
    try {
      result = await finishOAuth(provider, params, cookie);
    } catch (e) {
      const message = e instanceof AppError ? e.message : 'Sign-in failed';
      return { redirect: `${web}/login?error=${encodeURIComponent(message)}` };
    }
    const { profile, next } = result;
    let users = await this.auth.usersByIdentity(profile.provider, profile.subject);
    if (!users.length) {
      const [active, invited] = await Promise.all([this.auth.usersByEmail(profile.email), this.auth.invitedByEmail(profile.email)]);
      users = [...active, ...invited];
    }

    if (users.length === 1) {
      try {
        return { tokens: await this.linkAndSignIn(users[0]!, profile), next };
      } catch (e) {
        const message = e instanceof AppError ? e.message : 'Sign-in failed';
        return { redirect: `${web}/login?error=${encodeURIComponent(message)}` };
      }
    }
    if (users.length > 1) {
      const ticket = signTicket('choose', { provider: profile.provider, subject: profile.subject, email: profile.email, users } satisfies ChooseTicket, 10);
      return { redirect: `${web}/login?choose=${encodeURIComponent(ticket)}` };
    }
    if (!config().SIGNUP_ENABLED) {
      return { redirect: `${web}/login?error=${encodeURIComponent(`No account uses ${profile.email}. Ask your administrator for an invitation`)}` };
    }
    const ticket = signTicket('signup', { email: profile.email, name: profile.name, provider: profile.provider, subject: profile.subject } satisfies SignupTicket, 30);
    return { redirect: `${web}/signup?ticket=${encodeURIComponent(ticket)}` };
  }

  /** The workspaces a "choose" ticket offers, for the picker. */
  async workspaces(ticket: string) {
    const t = verifyTicket<ChooseTicket>('choose', ticket);
    const tenants = await this.db.client.tenant.findMany({ where: { id: { in: t.users.map((u) => u.tenantId) } }, select: { slug: true, name: true } });
    return { email: t.email, workspaces: tenants };
  }

  async chooseWorkspace(ticket: string, slug: string): Promise<TokenPair> {
    const t = verifyTicket<ChooseTicket>('choose', ticket);
    const tenant = await this.db.client.tenant.findUnique({ where: { slug } });
    const u = tenant && t.users.find((x) => x.tenantId === tenant.id);
    if (!u) throw AppError.badRequest('VALIDATION_FAILED', 'Choose one of the listed workspaces', [{ path: 'tenant', message: 'Not offered' }]);
    return this.linkAndSignIn(u, { provider: t.provider as ProviderProfile['provider'], subject: t.subject, email: t.email, emailVerified: true, name: '' });
  }

  private async linkAndSignIn(u: { tenantId: string; userId: string }, profile: ProviderProfile): Promise<TokenPair> {
    await this.db.tx(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: u.userId } });
      if (user.status === 'INVITED') {
        // The provider has verified this very email, as the invitation link would: the invitation is accepted.
        if (!profile.emailVerified || user.email !== profile.email.trim().toLowerCase()) {
          throw AppError.unauthorized('OAUTH_EMAIL_MISMATCH', `Your invitation was sent to ${user.email}. Sign in with that account`);
        }
        const settings = await tx.orgSettings.findUniqueOrThrow({ where: { tenantId: u.tenantId } });
        if (settings.require2fa) {
          throw AppError.unauthorized('TOTP_REQUIRED', 'Your organisation requires a password and an authenticator code. Use the link in your invitation email to choose a password');
        }
        await tx.user.update({ where: { id: user.id }, data: { status: 'ACTIVE', emailVerifiedAt: user.emailVerifiedAt ?? new Date() } });
      }
      await tx.userIdentity.upsert({
        where: { tenantId_provider_subject: { tenantId: u.tenantId, provider: profile.provider, subject: profile.subject } },
        create: { tenantId: u.tenantId, userId: u.userId, provider: profile.provider, subject: profile.subject, email: profile.email },
        update: {},
      });
      if (!user.emailVerifiedAt && user.email === profile.email) await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
    }, { tenantId: u.tenantId });
    return this.auth.sessionFor(u.tenantId, u.userId, `OAUTH_${profile.provider.toUpperCase()}`);
  }
}

const SignupBody = z.object({
  company: z.string().trim().min(2, 'Enter your company name').max(120),
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  password: z.string().min(1).max(200).optional(),
  phone: z.string().trim().max(30).regex(/^[+0-9 ()-]*$/, 'Use digits, spaces and + ( ) -').optional(),
  industry: z.string().trim().max(60).optional(),
  teamSize: z.enum(['1-10', '11-50', '51-200', '201-1000', '1000+']).optional(),
  country: z.string().length(2).optional(),
  /** From "Sign up with Google / Microsoft / Zoho": replaces email (and password). */
  ticket: z.string().max(4000).optional(),
}).strict();
type SignupBody = z.infer<typeof SignupBody>;

/** Refresh token cookie, as AuthController sets it. */
const REFRESH_COOKIE = 'crm_rt';
const OAUTH_COOKIE = 'crm_oauth';
const AUTH_PATH = '/api/v1/auth';

function setRefreshCookie(res: Response, pair: TokenPair) {
  res.cookie(REFRESH_COOKIE, pair.refreshToken, {
    httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: AUTH_PATH, maxAge: pair.refreshExpiresIn * 1000,
  });
}

function forBrowser(req: Request, res: Response, pair: TokenPair) {
  if (req.header('x-token-transport') !== 'cookie') return pair;
  setRefreshCookie(res, pair);
  const { refreshToken: _omit, ...rest } = pair;
  return rest;
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.header('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

@Controller('auth')
export class AccountController {
  constructor(private readonly accounts: AccountService) {}

  @Public()
  @Get('providers')
  providers() { return this.accounts.providers(); }

  @Public()
  @Post('signup')
  async signup(@Body(new ZodPipe(SignupBody)) body: SignupBody, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.accounts.signup(body);
    return { ...forBrowser(req, res, r.tokens), workspace: r.workspace };
  }

  @Public()
  @Post('verify-email')
  @HttpCode(200)
  verify(@Body(new ZodPipe(z.object({ token: z.string().max(4000) }).strict())) body: { token: string }) {
    return this.accounts.verifyEmail(body.token);
  }

  @Post('verify-email/resend')
  @HttpCode(204)
  resend() { return this.accounts.resendVerification(); }

  @Public()
  @Post('forgot-password')
  @HttpCode(204)
  forgot(@Body(new ZodPipe(z.object({ email: z.string().trim().email().max(254) }).strict())) body: { email: string }) {
    return this.accounts.forgotPassword(body.email);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(204)
  reset(@Body(new ZodPipe(z.object({ token: z.string().max(4000), password: z.string().min(1).max(200) }).strict())) body: { token: string; password: string }) {
    return this.accounts.resetPassword(body.token, body.password);
  }

  /** Browser navigation: off to the provider's sign-in page. */
  @Public()
  @Get('oauth/:provider/start')
  start(@Param('provider') provider: string, @Query('intent') intent: string | undefined, @Query('next') next: string | undefined, @Res() res: Response) {
    const s = startOAuth(provider, intent === 'signup' ? 'signup' : 'login', next);
    res.cookie(OAUTH_COOKIE, s.cookie, {
      httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: `${AUTH_PATH}/oauth`, maxAge: 10 * 60_000,
    });
    res.redirect(302, s.url);
  }

  /** The provider sends the browser back here. */
  @Public()
  @Get('oauth/:provider/callback')
  async callback(@Param('provider') provider: string, @Req() req: Request, @Res() res: Response) {
    const params = new URLSearchParams(req.url.split('?')[1] ?? '');
    const r = await this.accounts.oauthCallback(provider, params, readCookie(req, OAUTH_COOKIE));
    res.clearCookie(OAUTH_COOKIE, { path: `${AUTH_PATH}/oauth` });
    if ('redirect' in r) return res.redirect(302, r.redirect);
    setRefreshCookie(res, r.tokens);
    res.redirect(302, `${config().WEB_URL}/auth/callback${r.next ? `?next=${encodeURIComponent(r.next)}` : ''}`);
  }

  @Public()
  @Get('oauth/workspaces')
  workspaces(@Query('ticket') ticket: string) { return this.accounts.workspaces(ticket); }

  @Public()
  @Post('oauth/choose')
  @HttpCode(200)
  async choose(
    @Body(new ZodPipe(z.object({ ticket: z.string().max(4000), tenant: z.string().min(1).max(60) }).strict())) body: { ticket: string; tenant: string },
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return forBrowser(req, res, await this.accounts.chooseWorkspace(body.ticket, body.tenant));
  }
}
