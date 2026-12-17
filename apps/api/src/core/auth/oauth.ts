import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../config';
import { randomToken } from '../crypto/crypto';
import { AppError } from '../errors/app-error';

export type ProviderId = 'google' | 'microsoft' | 'zoho';
export const PROVIDERS: ProviderId[] = ['google', 'microsoft', 'zoho'];

/** What a provider tells us about the person after a successful sign-in. */
export interface ProviderProfile {
  provider: ProviderId;
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

interface ProviderSpec {
  label: string;
  clientId?: string;
  clientSecret?: string;
  authorizeUrl: string;
  tokenUrl: (callbackParams: URLSearchParams) => string;
  scope: string;
  pkce: boolean;
  extra?: Record<string, string>;
  profile: (accessToken: string, server: string) => Promise<ProviderProfile>;
}

async function getJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
  if (!r.ok) throw AppError.unauthorized('OAUTH_FAILED', `The provider refused the profile request (${r.status})`);
  return (await r.json()) as Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Zoho answers from the user's data centre; only its own account servers are trusted. */
const ZOHO_SERVER = /^https:\/\/accounts\.zoho\.(com|in|eu|com\.au|jp|com\.cn|sa|ca|uk)$/;

function specs(): Record<ProviderId, ProviderSpec> {
  const c = config();
  const ms = `https://login.microsoftonline.com/${encodeURIComponent(c.MICROSOFT_TENANT)}/oauth2/v2.0`;
  return {
    google: {
      label: 'Google', clientId: c.GOOGLE_CLIENT_ID, clientSecret: c.GOOGLE_CLIENT_SECRET,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: () => 'https://oauth2.googleapis.com/token',
      scope: 'openid email profile', pkce: true, extra: { prompt: 'select_account' },
      profile: async (token) => {
        const u = await getJson('https://openidconnect.googleapis.com/v1/userinfo', token);
        return { provider: 'google', subject: str(u.sub), email: str(u.email), emailVerified: u.email_verified === true, name: str(u.name) };
      },
    },
    microsoft: {
      label: 'Microsoft', clientId: c.MICROSOFT_CLIENT_ID, clientSecret: c.MICROSOFT_CLIENT_SECRET,
      authorizeUrl: `${ms}/authorize`, tokenUrl: () => `${ms}/token`,
      scope: 'openid email profile User.Read', pkce: true, extra: { prompt: 'select_account' },
      profile: async (token) => {
        const [oidc, me] = await Promise.all([
          getJson('https://graph.microsoft.com/oidc/userinfo', token),
          getJson('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', token),
        ]);
        const email = str(me.mail) || str(oidc.email) || str(me.userPrincipalName);
        // Work accounts are managed by their organisation; Microsoft does not send email_verified.
        return { provider: 'microsoft', subject: str(oidc.sub) || str(me.id), email, emailVerified: !!email, name: str(me.displayName) || str(oidc.name) };
      },
    },
    zoho: {
      label: 'Zoho', clientId: c.ZOHO_CLIENT_ID, clientSecret: c.ZOHO_CLIENT_SECRET,
      authorizeUrl: `${c.ZOHO_ACCOUNTS_URL}/oauth/v2/auth`,
      tokenUrl: (params) => `${zohoServer(params)}/oauth/v2/token`,
      scope: 'openid email profile', pkce: false, extra: { access_type: 'online', prompt: 'consent' },
      profile: async (token, server) => {
        const u = await getJson(`${server}/oauth/v2/userinfo`, token);
        const name = str(u.name) || [str(u.given_name), str(u.family_name)].filter(Boolean).join(' ');
        return { provider: 'zoho', subject: str(u.sub), email: str(u.email), emailVerified: u.email_verified !== false, name };
      },
    },
  };
}

function zohoServer(params: URLSearchParams): string {
  const s = params.get('accounts-server');
  return s && ZOHO_SERVER.test(s) ? s : config().ZOHO_ACCOUNTS_URL;
}

export function enabledProviders(): { id: ProviderId; label: string }[] {
  const all = specs();
  return PROVIDERS.filter((p) => all[p].clientId && all[p].clientSecret).map((p) => ({ id: p, label: all[p].label }));
}

function spec(provider: string): ProviderSpec & { id: ProviderId } {
  const all = specs();
  const s = (PROVIDERS as string[]).includes(provider) ? all[provider as ProviderId] : undefined;
  if (!s?.clientId || !s.clientSecret) throw AppError.notFound('This sign-in option is not set up');
  return { ...s, id: provider as ProviderId };
}

export const apiBase = () => config().PUBLIC_API_URL ?? `${config().WEB_URL}/api/v1`;
const redirectUri = (provider: ProviderId) => `${apiBase()}/auth/oauth/${provider}/callback`;

// ─────────────── Signed, short-lived tickets ───────────────

/**
 * Small signed payloads that travel through the browser: OAuth state, "pick a workspace" and
 * "finish sign-up" hand-offs, email verification and password reset links.
 */
export function signTicket(kind: string, payload: Record<string, unknown>, minutes: number): string {
  return jwt.sign({ ...payload, typ: `ticket:${kind}` }, config().JWT_ACCESS_SECRET, { algorithm: 'HS256', expiresIn: minutes * 60 });
}

export function verifyTicket<T extends Record<string, unknown>>(kind: string, token: string | undefined): T {
  try {
    if (!token) throw new Error('missing');
    const p = jwt.verify(token, config().JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    if (typeof p !== 'object' || p.typ !== `ticket:${kind}`) throw new Error('wrong kind');
    return p as T;
  } catch {
    throw AppError.badRequest('INVALID_TICKET', 'This link has expired or is not valid. Start again');
  }
}

// ─────────────── Authorization code flow ───────────────

export interface OAuthStart {
  url: string;
  /** Goes in an httpOnly cookie; checked against the state when the provider sends the user back. */
  cookie: string;
}

export function startOAuth(provider: string, intent: 'login' | 'signup', next?: string): OAuthStart {
  const s = spec(provider);
  const nonce = randomToken(16);
  const verifier = s.pkce ? randomToken(32) : undefined;
  const state = signTicket('oauth-state', { p: s.id, i: intent, n: nonce, next: next?.startsWith('/') ? next : undefined }, 10);
  const q = new URLSearchParams({
    client_id: s.clientId!, redirect_uri: redirectUri(s.id), response_type: 'code', scope: s.scope, state, ...(s.extra ?? {}),
  });
  if (verifier) {
    q.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    q.set('code_challenge_method', 'S256');
  }
  return { url: `${s.authorizeUrl}?${q.toString()}`, cookie: signTicket('oauth-cookie', { n: nonce, v: verifier }, 10) };
}

export interface OAuthResult {
  profile: ProviderProfile;
  intent: 'login' | 'signup';
  next?: string;
}

/** Check state against the cookie, swap the code for a token, read the profile. */
export async function finishOAuth(provider: string, params: URLSearchParams, cookie: string | undefined): Promise<OAuthResult> {
  const s = spec(provider);
  if (params.get('error')) throw AppError.unauthorized('OAUTH_CANCELLED', 'Sign-in was cancelled');
  const state = verifyTicket<{ p: string; i: 'login' | 'signup'; n: string; next?: string }>('oauth-state', params.get('state') ?? undefined);
  const saved = verifyTicket<{ n: string; v?: string }>('oauth-cookie', cookie);
  if (state.p !== s.id || state.n !== saved.n) throw AppError.unauthorized('OAUTH_STATE', 'Sign-in could not be verified. Try again');
  const code = params.get('code');
  if (!code) throw AppError.unauthorized('OAUTH_FAILED', 'The provider did not return a code');

  const tokenRes = await fetch(s.tokenUrl(params), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri(s.id), client_id: s.clientId!, client_secret: s.clientSecret!,
      ...(saved.v ? { code_verifier: saved.v } : {}),
    }),
  });
  const tokens = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
  if (!tokenRes.ok || !tokens.access_token) throw AppError.unauthorized('OAUTH_FAILED', 'The provider did not accept the sign-in');
  const server = s.id === 'zoho' ? zohoServer(params) : '';
  const profile = await s.profile(tokens.access_token, server);
  if (!profile.subject || !profile.email) throw AppError.unauthorized('OAUTH_FAILED', 'The provider did not share an email address');
  if (!profile.emailVerified) throw AppError.unauthorized('EMAIL_NOT_VERIFIED', `Verify your email with ${s.label} first`);
  profile.email = profile.email.trim().toLowerCase();
  return { profile, intent: state.i, next: state.next };
}
