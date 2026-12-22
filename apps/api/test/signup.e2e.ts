import { randomBytes } from 'node:crypto';
import { createUser, provisionTenant } from '../src/seed/provision';
import { TEST_OUTBOX } from '../src/core/mail/mail.service';
import { bearer, createWorld, type TestWorld } from './helpers';

let w: TestWorld;
const realFetch = global.fetch;

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = 'test-google-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret';
  process.env.WEB_URL = 'http://web.test';
  w = await createWorld();
});
afterAll(async () => {
  global.fetch = realFetch;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.WEB_URL;
  await w.close();
});

const api = (path: string) => `/api/v1${path}`;
const email = `owner-${Date.now()}@acme.example`;
const PASSWORD = 'Sunrise-Orchard-42';
const lastMailTo = (to: string) => [...TEST_OUTBOX].reverse().find((m) => m.to === to)!;
const tokenFrom = (text: string, page: string) => decodeURIComponent(new RegExp(`${page}\\?token=([^\\s]+)`).exec(text)![1]!);
const me = (token: string) => w.http().get(api('/auth/me')).set('Authorization', `Bearer ${token}`);

describe('sign-up', () => {
  it('lists the sign-in options that are set up', async () => {
    const r = await w.http().get(api('/auth/providers')).expect(200);
    expect(r.body).toEqual({ providers: [{ id: 'google', label: 'Google' }], signupEnabled: true, trialDays: 14 });
  });

  it('creates an organisation on a trial with the new user as administrator', async () => {
    expect((await w.http().post(api('/auth/signup')).send({ company: 'Acme Infotech', name: 'Owner', email, password: 'short' }).expect(400)).body.code)
      .toBe('WEAK_PASSWORD');
    const r = await w.http().post(api('/auth/signup')).send({
      company: 'Acme Infotech', name: 'Olivia Owner', email, password: PASSWORD, phone: '+91 98200 00000', teamSize: '11-50', industry: 'IT services',
    }).expect(201);
    expect(r.body.workspace).toEqual({ slug: 'acme-infotech', name: 'Acme Infotech' });
    const profile = (await me(r.body.accessToken).expect(200)).body;
    expect(profile).toMatchObject({
      email, name: 'Olivia Owner', emailVerified: false, profile: { name: 'Administrator' },
      tenant: { slug: 'acme-infotech', name: 'Acme Infotech', plan: 'TRIAL' },
    });
    expect(new Date(profile.tenant.trialEndsAt).getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    const mods = (await w.http().get(api('/meta/modules')).set('Authorization', `Bearer ${r.body.accessToken}`).expect(200)).body;
    expect(mods).toHaveLength(14);
    expect((await w.http().get(api('/warehouses')).set('Authorization', `Bearer ${r.body.accessToken}`).expect(200)).body[0].name).toBe('Main warehouse');

    const mail = lastMailTo(email);
    expect(mail.subject).toBe('Confirm your email');
    await w.http().post(api('/auth/verify-email')).send({ token: tokenFrom(mail.text, 'verify-email') }).expect(200);
    expect((await me(r.body.accessToken).expect(200)).body.emailVerified).toBe(true);
    expect((await w.http().post(api('/auth/verify-email')).send({ token: 'nope' }).expect(400)).body.code).toBe('INVALID_TICKET');
  });

  it('allows one organisation per email and per mobile number', async () => {
    const signup = (body: object) => w.http().post(api('/auth/signup')).send({ company: 'Second Co', name: 'Olivia', password: PASSWORD, ...body });
    expect((await signup({ email: 'fresh@acme.example' }).expect(400)).body.details).toEqual([{ path: 'phone', message: expect.stringMatching(/mobile/) }]);
    const byEmail = await signup({ email: email.toUpperCase(), phone: '+91 99999 11111' }).expect(409);
    expect(byEmail.body).toMatchObject({ code: 'EMAIL_TAKEN', details: [{ path: 'email' }] });
    // The same number written differently.
    expect((await signup({ email: 'fresh@acme.example', phone: '098200-00000' }).expect(409)).body.code).toBe('MOBILE_TAKEN');
    // A member of another organisation (here invited) cannot start their own with that email either.
    const member = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Member' });
    expect((await signup({ email: member.email, phone: '+91 99999 22222' }).expect(409)).body.code).toBe('EMAIL_TAKEN');
    await signup({ email: 'fresh@acme.example', phone: '+91 99999 33333' }).expect(201);
  });

  it('signs in with email alone, and asks which workspace when the email is in two', async () => {
    await w.http().post(api('/auth/login')).send({ email, password: PASSWORD }).expect(200);
    // A second workspace for the same person comes from an invitation (sign-up refuses a used email).
    const tenant = await w.db.client.tenant.findUniqueOrThrow({ where: { slug: 'acme-infotech' } });
    const other = await provisionTenant(w.db, `acme-infotech-${randomBytes(2).toString('hex')}`, 'Acme Infotech');
    await createUser(w.db, other.tenantId, { email, name: 'Olivia', password: PASSWORD, roleId: other.roles.ceo!, profileId: other.profiles.Administrator! });
    expect(tenant.id).not.toBe(other.tenantId);
    const choose = await w.http().post(api('/auth/login')).send({ email, password: PASSWORD }).expect(409);
    expect(choose.body.code).toBe('CHOOSE_WORKSPACE');
    const slugs = choose.body.details.workspaces.map((x: { slug: string }) => x.slug);
    expect(slugs).toHaveLength(2);
    expect(slugs[1]).toMatch(/^acme-infotech-[0-9a-f]{4}$/);
    expect((await w.http().post(api('/auth/login')).send({ email, password: 'Wrong-password-1' }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    await w.http().post(api('/auth/login')).send({ email, password: PASSWORD, tenant: slugs[1] }).expect(200);
  });

  it('resets a forgotten password once, and signs out old sessions', async () => {
    const before = TEST_OUTBOX.length;
    await w.http().post(api('/auth/forgot-password')).send({ email: 'nobody@nowhere.example' }).expect(204);
    expect(TEST_OUTBOX.length).toBe(before);
    const session = await w.http().post(api('/auth/login')).send({ email, password: PASSWORD, tenant: 'acme-infotech' }).expect(200);

    await w.http().post(api('/auth/forgot-password')).send({ email }).expect(204);
    expect(TEST_OUTBOX.length).toBe(before + 2); // one per workspace
    const mail = TEST_OUTBOX.slice(before).find((m) => m.subject === 'Reset your password for Acme Infotech')!;
    const token = tokenFrom(mail.text, 'reset-password');
    await w.http().post(api('/auth/reset-password')).send({ token, password: 'New-Harbour-Lights-7' }).expect(204);
    expect((await w.http().post(api('/auth/reset-password')).send({ token, password: 'Another-One-Here-8' }).expect(400)).body.code).toBe('INVALID_TICKET');
    await w.http().post(api('/auth/refresh')).send({ refreshToken: session.body.refreshToken }).expect(401);
    await w.http().post(api('/auth/login')).send({ email, password: 'New-Harbour-Lights-7', tenant: 'acme-infotech' }).expect(200);
  });
});

describe('Sign in with Google', () => {
  const google = { sub: 'google-123', email: 'priya@startup.example', email_verified: true, name: 'Priya Patel' };

  beforeAll(() => {
    global.fetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(String(init?.body));
        if (body.get('code') !== 'good-code' || !body.get('code_verifier')) return new Response('{}', { status: 400 });
        return new Response(JSON.stringify({ access_token: 'g-access' }), { status: 200 });
      }
      if (u === 'https://openidconnect.googleapis.com/v1/userinfo') return new Response(JSON.stringify(google), { status: 200 });
      return realFetch(url, init);
    }) as typeof fetch;
  });

  /** Start the flow, then come back from "Google" with a code. */
  async function roundTrip(code = 'good-code', intent = 'login') {
    const start = await w.http().get(api(`/auth/oauth/google/start?intent=${intent}&next=/deals`)).expect(302);
    const location = new URL(start.headers.location!);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('redirect_uri')).toBe('http://web.test/api/v1/auth/oauth/google/callback');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const cookie = (start.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('crm_oauth='))!.split(';')[0]!;
    return w.http().get(api(`/auth/oauth/google/callback?code=${code}&state=${encodeURIComponent(location.searchParams.get('state')!)}`))
      .set('Cookie', cookie).expect(302);
  }

  it('sends a new person to sign-up with their verified email, then signs them in', async () => {
    const back = await roundTrip();
    const to = new URL(back.headers.location!);
    expect(to.pathname).toBe('/signup');
    const ticket = to.searchParams.get('ticket')!;
    const r = await w.http().post(api('/auth/signup')).send({ company: 'Startup Labs', ticket, phone: '+91 97000 12345' }).expect(201);
    expect((await me(r.body.accessToken).expect(200)).body).toMatchObject({ email: google.email, name: 'Priya Patel', emailVerified: true });
    // No password was set: password sign-in is refused.
    await w.http().post(api('/auth/login')).send({ email: google.email, password: 'anything-at-all' }).expect(401);

    const again = await roundTrip();
    expect(again.headers.location).toBe('http://web.test/auth/callback?next=%2Fdeals');
    const rt = (again.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('crm_rt='))!.split(';')[0]!;
    const refreshed = await w.http().post(api('/auth/refresh')).set('Cookie', rt).set('X-Token-Transport', 'cookie').send({}).expect(200);
    expect((await me(refreshed.body.accessToken).expect(200)).body.tenant.name).toBe('Startup Labs');
  });

  it('rejects a forged state or a refused code', async () => {
    const forged = await w.http().get(api('/auth/oauth/google/callback?code=good-code&state=forged')).expect(302);
    expect(forged.headers.location).toMatch(/^http:\/\/web\.test\/login\?error=/);
    const refused = await roundTrip('bad-code');
    expect(decodeURIComponent(refused.headers.location!)).toMatch(/did not accept/);
  });

  it('links a Google account to existing users by verified email, with a workspace choice', async () => {
    google.sub = 'google-456';
    google.email = email;
    const back = await roundTrip();
    const to = new URL(back.headers.location!);
    expect(to.pathname).toBe('/login');
    const ticket = to.searchParams.get('choose')!;
    const list = await w.http().get(api(`/auth/oauth/workspaces?ticket=${encodeURIComponent(ticket)}`)).expect(200);
    expect(list.body.workspaces.map((x: { name: string }) => x.name)).toEqual(['Acme Infotech', 'Acme Infotech']);
    const r = await w.http().post(api('/auth/oauth/choose')).send({ ticket, tenant: 'acme-infotech' }).expect(200);
    expect((await me(r.body.accessToken).expect(200)).body.tenant.slug).toBe('acme-infotech');
    await w.http().post(api('/auth/oauth/choose')).send({ ticket, tenant: 'startup-labs' }).expect(400);
  });

  it('accepts an invitation when the invited person continues with Google with that email, unless 2FA is required', async () => {
    const admin = await w.user({ role: 'ceo', profile: 'Administrator' });
    const invited = `kavya-${Date.now()}@invited.example`;
    const made = await w.http().post(api('/admin/users')).set(bearer(admin)).send({
      name: 'Kavya Invited', email: invited, roleId: w.tenant.roles['ceo/sales/exec']!, profileId: w.tenant.profiles['Sales Executive']!,
    }).expect(201);
    expect(made.body.status).toBe('INVITED');
    expect(lastMailTo(invited).text).toContain(`Or use Continue with Google on the sign-in page, with ${invited}.`);
    const status = async () => (await w.db.tx((tx) => tx.user.findUniqueOrThrow({ where: { id: made.body.id } }), { tenantId: w.tenant.tenantId })).status;
    const require2fa = (on: boolean) => w.db.tx((tx) => tx.orgSettings.update({ where: { tenantId: w.tenant.tenantId }, data: { require2fa: on } }), { tenantId: w.tenant.tenantId });

    google.sub = 'google-invited';
    google.email = invited.toUpperCase(); // providers may send another case
    await require2fa(true);
    try {
      const refused = await roundTrip();
      expect(refused.headers.location).toMatch(/^http:\/\/web\.test\/login\?error=/);
      expect(decodeURIComponent(refused.headers.location!)).toMatch(/invitation email to choose a password/);
      expect(await status()).toBe('INVITED');
    } finally {
      await require2fa(false);
    }

    const back = await roundTrip();
    expect(back.headers.location).toBe('http://web.test/auth/callback?next=%2Fdeals');
    expect(await status()).toBe('ACTIVE');
    const rt = (back.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('crm_rt='))!.split(';')[0]!;
    const refreshed = await w.http().post(api('/auth/refresh')).set('Cookie', rt).set('X-Token-Transport', 'cookie').send({}).expect(200);
    expect((await me(refreshed.body.accessToken).expect(200)).body).toMatchObject({ email: invited, emailVerified: true, tenant: { slug: w.tenant.slug } });
    // Linked now: the next sign-in finds the user by the Google account itself.
    expect((await roundTrip()).headers.location).toBe('http://web.test/auth/callback?next=%2Fdeals');
  });

  it('hides providers that are not set up', async () => {
    await w.http().get(api('/auth/oauth/zoho/start')).expect(404);
  });
});
