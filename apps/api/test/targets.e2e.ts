import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let manager: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);

const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const [y, m] = today.split('-').map(Number) as [number, number];
const fy = m >= 4 ? y : y - 1;
const monthStart = `${today.slice(0, 7)}-01`;
const qStartMonth = [4, 7, 10, 1].find((s) => (s === 1 ? m <= 3 : m >= s && m < s + 3))!;
const quarterStart = `${qStartMonth === 1 && m <= 3 ? y : y}-${String(qStartMonth).padStart(2, '0')}-01`;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  manager = await w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Mona Manager' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

const invoiceFor = async (owner: TestUser, amount: string, opts: { issue?: boolean; proforma?: boolean } = {}) => {
  const inv = (await post(admin, '/invoices', {
    subject: 'Services', entityId, accountId, invoiceDate: today, ownerId: owner.id, ...(opts.proforma ? { invoiceType: 'Proforma' } : {}),
    lines: [{ description: 'Consulting', hsnSac: '998313', quantity: '1', unitPrice: amount, taxRate: '18' }],
  }).expect(201)).body;
  if (opts.issue !== false) await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);
  return inv;
};

describe('sales targets', () => {
  it('lets admins set monthly and quarterly targets, and checks the periods', async () => {
    expect((await put(exec, '/targets', { targets: [{ userId: exec.id, periodType: 'Month', periodStart: monthStart, amount: '1' }] }).expect(403)).body.code).toBe('FORBIDDEN');
    const bad = await put(admin, '/targets', { targets: [{ userId: exec.id, periodType: 'Quarter', periodStart: `${fy}-05-01`, amount: '1' }] }).expect(400);
    expect(bad.body.details[0].path).toBe('targets.0.periodStart');
    await put(admin, '/targets', {
      targets: [
        { userId: exec.id, periodType: 'Month', periodStart: monthStart, amount: '100000' },
        { userId: exec.id, periodType: 'Quarter', periodStart: quarterStart, amount: '250000' },
        { userId: manager.id, periodType: 'Month', periodStart: monthStart, amount: '50000' },
      ],
    }).expect(200);
  });

  it('measures issued tax invoices the person owns, before GST by default', async () => {
    await invoiceFor(exec, '50000.00');
    await invoiceFor(exec, '7000.00', { issue: false });
    await invoiceFor(exec, '9000.00', { proforma: true });
    await invoiceFor(manager, '10000.00');

    const mine = (await get(exec, '/targets').expect(200)).body;
    expect(mine).toMatchObject({ fy, basis: 'TAXABLE', canManage: false });
    expect(mine.users.map((u: { user: { name: string } }) => u.user.name)).toEqual(['Esha Exec']);
    const row = mine.users[0];
    expect(row.months.find((c: { start: string }) => c.start === monthStart)).toMatchObject({ target: '100000.00', achieved: '50000.00', percent: 50 });
    expect(row.quarters.find((c: { start: string }) => c.start === quarterStart)).toMatchObject({ target: '250000.00', ownTarget: true, achieved: '50000.00', percent: 20 });
    expect(row.year).toMatchObject({ target: '250000.00', achieved: '50000.00' });

    // A manager sees the people below them; an admin sees everyone.
    const team = (await get(manager, '/targets').expect(200)).body.users.map((u: { user: { name: string } }) => u.user.name);
    expect(team).toEqual(expect.arrayContaining(['Esha Exec', 'Mona Manager']));
    expect(team).not.toContain('Asha Admin');
    const all = (await get(admin, '/targets').expect(200)).body;
    expect(all.canManage).toBe(true);
    const mona = all.users.find((u: { user: { name: string } }) => u.user.name === 'Mona Manager');
    // No quarter target of her own: the quarter adds up her month targets.
    expect(mona.quarters.find((c: { start: string }) => c.start === quarterStart)).toMatchObject({ target: '50000.00', ownTarget: false, achieved: '10000.00', percent: 20 });

    expect((await get(exec, '/targets/me').expect(200)).body).toMatchObject({
      month: { start: monthStart, target: '100000.00', achieved: '50000.00', percent: 50 },
      quarter: { start: quarterStart, target: '250000.00', achieved: '50000.00' },
    });
  });

  it('can measure on the grand total instead', async () => {
    await w.http().patch(api('/targets/settings')).set(bearer(exec)).send({ basis: 'GRAND_TOTAL' }).expect(403);
    await w.http().patch(api('/targets/settings')).set(bearer(admin)).send({ basis: 'GRAND_TOTAL' }).expect(200);
    expect((await get(exec, '/targets/me').expect(200)).body.month).toMatchObject({ achieved: '59000.00', percent: 59 });
    // Removing a target.
    await put(admin, '/targets', { targets: [{ userId: exec.id, periodType: 'Month', periodStart: monthStart, amount: null }] }).expect(200);
    expect((await get(exec, '/targets/me').expect(200)).body.month.target).toBeNull();
  });
});
