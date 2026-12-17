import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
});
afterAll(async () => { await w.close(); });

describe('dashboard', () => {
  it('summarises leads and the pipeline within the caller scope', async () => {
    await post(admin, '/leads', { lastName: 'Admin lead', company: 'A' }).expect(201);
    await post(exec, '/leads', { lastName: 'Exec lead', company: 'B' }).expect(201);
    await post(exec, '/deals', { name: 'Exec deal', amount: '50000' }).expect(201);
    await post(admin, '/deals', { name: 'Admin deal', amount: '25000' }).expect(201);

    const a = (await get(admin, '/dashboard').expect(200)).body;
    expect(a.leads.total).toBe(2);
    expect(a.leads.newThisMonth).toBe(2);
    expect(a.deals.openCount).toBe(2);
    expect(a.deals.openValue).toBe('75000.00');
    expect(a.deals.pipeline.stages[0].count).toBe(2);
    expect(a.invoices.byMonth).toHaveLength(6);
    expect(a.inventory).toBeDefined();
    expect(a.setup.users).toBeGreaterThanOrEqual(2);

    const e = (await get(exec, '/dashboard').expect(200)).body;
    expect(e.leads.total).toBe(1);
    expect(e.deals.openValue).toBe('50000.00');
  });
});
