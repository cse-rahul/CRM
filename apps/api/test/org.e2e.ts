import { TEST_OUTBOX } from '../src/core/mail/mail.service';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const setSeats = (n: number) => w.db.client.tenant.update({ where: { id: w.tenant.tenantId }, data: { seats: n } });
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
});
afterAll(async () => { await w.close(); });

describe('organisation subscription and users', () => {
  it('shows the plan, licences and dates to administrators only', async () => {
    const r = await get(admin, '/admin/subscription').expect(200);
    expect(r.body).toMatchObject({ licences: { total: 10, used: 2, available: 8, active: 2, invited: 0 } });
    expect(r.body.plan).toBeDefined();
    await get(exec, '/admin/subscription').expect(403);
  });

  it('invites a user, who takes a licence and joins through the emailed link', async () => {
    const body = { name: 'Neha New', email: 'neha@example.test', roleId: w.tenant.roles['ceo/sales/exec']!, profileId: w.tenant.profiles['Sales Executive']! };
    const u = await post(admin, '/admin/users', body).expect(201);
    expect(u.body).toMatchObject({ status: 'INVITED', email: 'neha@example.test' });
    expect((await post(admin, '/admin/users', body).expect(409)).body.code).toBe('EMAIL_TAKEN');
    expect((await get(admin, '/admin/subscription').expect(200)).body.licences).toMatchObject({ used: 3, invited: 1 });

    const mail = [...TEST_OUTBOX].reverse().find((m) => m.to === 'neha@example.test');
    expect(mail?.subject).toMatch(/invited you/);
    const token = decodeURIComponent(/token=([^&\s]+)/.exec(mail!.text)![1]!);
    await w.http().post(api('/auth/reset-password')).send({ token, password: 'Welcome-2-Team!' }).expect(204);
    const login = await w.http().post(api('/auth/login')).send({ tenant: w.tenant.slug, email: 'neha@example.test', password: 'Welcome-2-Team!' }).expect(200);
    expect(login.body.accessToken).toBeTruthy();
  });

  it('deactivates a leaver, hands their records over and frees the licence', async () => {
    const acct = await post(exec, '/accounts', { name: 'Leaver Co' }).expect(201);
    const own = await get(admin, `/admin/users/${exec.id}/ownership`).expect(200);
    expect(own.body.total).toBeGreaterThanOrEqual(1);
    expect((await post(admin, `/admin/users/${admin.id}/deactivate`).expect(409)).body.code).toBe('CANNOT_DEACTIVATE_SELF');

    const r = await post(admin, `/admin/users/${exec.id}/deactivate`, { transferTo: admin.id }).expect(200);
    expect(r.body).toMatchObject({ status: 'DISABLED' });
    expect(r.body.transferred).toBeGreaterThanOrEqual(1);
    expect((await get(admin, `/accounts/${acct.body.id}`).expect(200)).body.owner.id).toBe(admin.id);
    await get(exec, '/accounts').expect(401);
    expect((await get(admin, '/admin/subscription').expect(200)).body.licences).toMatchObject({ used: 2, inactive: 1 });
  });

  it('needs a free licence to invite or reactivate', async () => {
    await setSeats(2);
    const r = await post(admin, '/admin/users', { name: 'Too Many', email: 'more@example.test', roleId: w.tenant.roles['ceo/sales/exec']!, profileId: w.tenant.profiles['Sales Executive']! }).expect(409);
    expect(r.body).toMatchObject({ code: 'NO_FREE_LICENCE', details: { total: 2, used: 2 } });
    expect((await post(admin, `/admin/users/${exec.id}/activate`).expect(409)).body.code).toBe('NO_FREE_LICENCE');
    await setSeats(3);
    expect((await post(admin, `/admin/users/${exec.id}/activate`).expect(200)).body.status).toBe('ACTIVE');
  });
});
