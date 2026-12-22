import { bearer, createWorld, PASSWORD, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;

const api = (path: string) => `/api/v1${path}`;
const setTenant = (data: object) => w.db.client.tenant.update({ where: { id: w.tenant.tenantId }, data });
const day = 24 * 3600 * 1000;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
});
afterAll(async () => { await w.close(); });

describe('organisation state set by Nimit360', () => {
  it('keeps an organisation whose trial has ended read-only: it can view and export, not add or change', async () => {
    const acct = await w.http().post(api('/accounts')).set(bearer(admin)).send({ name: 'Before The End' }).expect(201);
    await setTenant({ plan: 'TRIAL', trialEndsAt: new Date(Date.now() - day) });

    const me = await w.http().get(api('/auth/me')).set(bearer(admin)).expect(200);
    expect(me.body.tenant.subscriptionExpired).toBe(true);
    await w.http().get(api(`/accounts/${acct.body.id}`)).set(bearer(admin)).expect(200);
    await w.http().get(api('/exports/ACCOUNT')).set(bearer(admin)).expect(200);
    const blocked = await w.http().post(api('/accounts')).set(bearer(admin)).send({ name: 'After The End' }).expect(403);
    expect(blocked.body.code).toBe('SUBSCRIPTION_EXPIRED');
    await w.http().patch(api(`/accounts/${acct.body.id}`)).set(bearer(admin)).send({ name: 'Renamed', version: acct.body.version }).expect(403);

    // Extended: everything works again at once.
    await setTenant({ trialEndsAt: new Date(Date.now() + 7 * day) });
    expect((await w.http().get(api('/auth/me')).set(bearer(admin)).expect(200)).body.tenant.subscriptionExpired).toBe(false);
    await w.http().post(api('/accounts')).set(bearer(admin)).send({ name: 'After The Extension' }).expect(201);
  });

  it('applies the same to a paid subscription that has ended', async () => {
    await setTenant({ plan: 'GROWTH', subscriptionStartsAt: new Date(Date.now() - 400 * day), subscriptionEndsAt: new Date(Date.now() - day) });
    expect((await w.http().post(api('/accounts')).set(bearer(admin)).send({ name: 'Lapsed' }).expect(403)).body.code).toBe('SUBSCRIPTION_EXPIRED');
    await setTenant({ subscriptionEndsAt: new Date(Date.now() + 30 * day) });
    await w.http().post(api('/accounts')).set(bearer(admin)).send({ name: 'Renewed' }).expect(201);
  });

  it('signs a suspended organisation out of everything until it is reactivated', async () => {
    await setTenant({ status: 'SUSPENDED' });
    const r = await w.http().get(api('/accounts')).set(bearer(admin)).expect(401);
    expect(r.body.code).toBe('TENANT_SUSPENDED');
    const login = await w.http().post(api('/auth/login')).send({ tenant: w.tenant.slug, email: admin.email, password: PASSWORD }).expect(401);
    expect(login.body.code).toBe('TENANT_SUSPENDED');
    await setTenant({ status: 'ACTIVE' });
    await w.http().get(api('/accounts')).set(bearer(admin)).expect(200);
  });
});
