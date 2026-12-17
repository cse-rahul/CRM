import { decryptSecret } from '../src/core/crypto/crypto';
import { totp } from '../src/core/crypto/totp';
import { bearer, createWorld, PASSWORD, type TestWorld } from './helpers';

let w: TestWorld;
beforeAll(async () => { w = await createWorld(); });
afterAll(async () => { await w.close(); });

describe('login', () => {
  it('returns tokens and /me identifies the user', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Asha' });
    const me = await w.http().get('/api/v1/auth/me').set(bearer(u)).expect(200);
    expect(me.body).toMatchObject({ email: u.email, name: 'Asha', profile: { name: 'Sales Manager' }, role: { path: 'ceo/sales' } });
    expect(me.body.modules.ACCOUNT).toEqual({ view: true, create: true, edit: true, delete: true, import: true, export: true });
    expect(me.body.modules).not.toHaveProperty('INVOICE');
  });

  it('refuses a wrong password and an unknown tenant with the same error', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    const bad = await w.login(u.email, 'wrong-password').expect(401);
    expect(bad.body).toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });
    expect(bad.body.requestId).toBeTruthy();
    const noTenant = await w.http().post('/api/v1/auth/login').send({ tenant: 'nope', email: u.email, password: PASSWORD }).expect(401);
    expect(noTenant.body.code).toBe('INVALID_CREDENTIALS');
    const noUser = await w.login('nobody@example.com').expect(401);
    expect(noUser.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks the account after 5 failures, even for the right password', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    for (let i = 0; i < 5; i++) await w.login(u.email, 'wrong-password').expect(401);
    const locked = await w.login(u.email).expect(401);
    expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    const attempts = await w.db.tx((tx) => tx.loginAttempt.count({ where: { email: u.email, success: false } }), { tenantId: w.tenant.tenantId });
    expect(attempts).toBe(6);
  });

  it('rejects requests without a valid token', async () => {
    expect((await w.http().get('/api/v1/auth/me').expect(401)).body.code).toBe('UNAUTHENTICATED');
    expect((await w.http().get('/api/v1/auth/me').set('Authorization', 'Bearer junk').expect(401)).body.code).toBe('INVALID_TOKEN');
  });
});

describe('refresh token rotation', () => {
  it('rotates, and reuse of an old token ends the session', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    const r1 = await w.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
    expect(r1.body.refreshToken).not.toBe(u.refreshToken);

    const reuse = await w.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
    expect(reuse.body.code).toBe('REFRESH_TOKEN_REUSED');
    // The new token died with the session, and so did the access token.
    await w.http().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken }).expect(401);
    await w.http().get('/api/v1/auth/me').set(bearer({ token: r1.body.accessToken })).expect(401);
  });

  it('logout revokes the session', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    await w.http().post('/api/v1/auth/logout').set(bearer(u)).expect(204);
    await w.http().get('/api/v1/auth/me').set(bearer(u)).expect(401);
    await w.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
  });
});

describe('two-factor authentication', () => {
  it('enrols, then requires a code at login', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    const setup = await w.http().post('/api/v1/auth/2fa/setup').set(bearer(u)).expect(201);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    await w.http().post('/api/v1/auth/2fa/enable').set(bearer(u)).send({ code: '000000' }).expect(400);
    await w.http().post('/api/v1/auth/2fa/enable').set(bearer(u)).send({ code: totp(setup.body.secret) }).expect(204);

    // The seed is stored encrypted, never in clear.
    const row = await w.db.tx((tx) => tx.user.findUniqueOrThrow({ where: { id: u.id } }), { tenantId: w.tenant.tenantId });
    expect(row.totpSecretEnc).not.toContain(setup.body.secret);
    expect(decryptSecret(row.totpSecretEnc!)).toBe(setup.body.secret);

    expect((await w.login(u.email).expect(401)).body.code).toBe('TOTP_REQUIRED');
    expect((await w.login(u.email, PASSWORD, '000000').expect(401)).body.code).toBe('INVALID_TOTP');
    await w.login(u.email, PASSWORD, totp(setup.body.secret)).expect(200);
  });
});

describe('password change', () => {
  it('enforces strength and history, and ends other sessions', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    const other = (await w.login(u.email).expect(200)).body;
    const change = (currentPassword: string, newPassword: string) =>
      w.http().post('/api/v1/auth/change-password').set(bearer(u)).send({ currentPassword, newPassword });

    expect((await change('wrong', 'An0ther-Passw0rd!').expect(400)).body.code).toBe('WRONG_PASSWORD');
    expect((await change(PASSWORD, 'short').expect(400)).body.code).toBe('WEAK_PASSWORD');
    expect((await change(PASSWORD, PASSWORD).expect(400)).body.code).toBe('PASSWORD_REUSED');
    await change(PASSWORD, 'An0ther-Passw0rd!').expect(204);
    expect((await change('An0ther-Passw0rd!', PASSWORD).expect(400)).body.code).toBe('PASSWORD_REUSED');

    await w.http().get('/api/v1/auth/me').set(bearer(u)).expect(200); // this session stays
    await w.http().get('/api/v1/auth/me').set(bearer({ token: other.accessToken })).expect(401);
    await w.login(u.email, 'An0ther-Passw0rd!').expect(200);
  });
});

describe('API keys', () => {
  it('authenticate as their owner and stop working when revoked', async () => {
    const admin = await w.user({ role: 'ceo', profile: 'Administrator' });
    const created = await w.http().post('/api/v1/api-keys').set(bearer(admin)).send({ name: 'Tally sync' }).expect(201);
    expect(created.body.key).toMatch(/^crm_/);

    const me = await w.http().get('/api/v1/auth/me').set('X-API-Key', created.body.key).expect(200);
    expect(me.body).toMatchObject({ id: admin.id, actorType: 'API_KEY' });

    const list = await w.http().get('/api/v1/api-keys').set(bearer(admin)).expect(200);
    expect(list.body[0]).not.toHaveProperty('keyHash');

    await w.http().delete(`/api/v1/api-keys/${created.body.id}`).set(bearer(admin)).expect(204);
    await w.http().get('/api/v1/auth/me').set('X-API-Key', created.body.key).expect(401);
  });

  it('need the api_keys.manage permission', async () => {
    const rep = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
    const r = await w.http().post('/api/v1/api-keys').set(bearer(rep)).send({ name: 'x' }).expect(403);
    expect(r.body.code).toBe('SYSTEM_PERMISSION_REQUIRED');
  });
});

describe('IP allow-list', () => {
  it('blocks requests from outside the list', async () => {
    const u = await w.user({ role: 'ceo', profile: 'Administrator' });
    await w.db.tx(async (tx) => {
      await tx.ipAllowlistEntry.create({ data: { tenantId: w.tenant.tenantId, cidr: '10.20.0.0/16' } });
      await tx.orgSettings.update({ where: { tenantId: w.tenant.tenantId }, data: { ipAllowlistEnabled: true } });
    }, { tenantId: w.tenant.tenantId });
    try {
      expect((await w.http().get('/api/v1/auth/me').set(bearer(u)).expect(403)).body.code).toBe('IP_NOT_ALLOWED');
      expect((await w.login(u.email).expect(403)).body.code).toBe('IP_NOT_ALLOWED');
      await w.db.tx((tx) => tx.ipAllowlistEntry.create({ data: { tenantId: w.tenant.tenantId, cidr: '127.0.0.1' } }), { tenantId: w.tenant.tenantId });
      await w.http().get('/api/v1/auth/me').set(bearer(u)).expect(200);
    } finally {
      await w.db.tx((tx) => tx.orgSettings.update({ where: { tenantId: w.tenant.tenantId }, data: { ipAllowlistEnabled: false } }), { tenantId: w.tenant.tenantId });
    }
  });
});

describe('browser cookie transport', () => {
  it('keeps the refresh token in an httpOnly cookie, never in the body', async () => {
    const u = await w.user({ role: 'ceo/sales', profile: 'Sales Manager' });
    const res = await w.http().post('/api/v1/auth/login').set('X-Token-Transport', 'cookie')
      .send({ tenant: w.tenant.slug, email: u.email, password: PASSWORD }).expect(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body).not.toHaveProperty('refreshToken');
    const cookie = res.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/^crm_rt=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);

    const pair = cookie.split(';')[0]!;
    const r = await w.http().post('/api/v1/auth/refresh').set('X-Token-Transport', 'cookie').set('Cookie', pair).send({}).expect(200);
    expect(r.body).not.toHaveProperty('refreshToken');
    const rotated = (r.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect(rotated).not.toBe(pair);

    // Reusing the old cookie ends the session and clears the cookie.
    const reuse = await w.http().post('/api/v1/auth/refresh').set('X-Token-Transport', 'cookie').set('Cookie', pair).send({}).expect(401);
    expect((reuse.headers['set-cookie'] as unknown as string[])[0]).toMatch(/^crm_rt=;/);
    await w.http().post('/api/v1/auth/refresh').send({}).expect(401);
  });
});
