import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let accountId: string;
let firewall: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patchLine = (u: TestUser, inv: string, line: string, body: object) => w.http().patch(api(`/invoices/${inv}/lines/${line}/coverage`)).set(bearer(u)).send(body);

const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
  firewall = (await post(admin, '/products', {
    name: 'Firewall', category: 'Hardware', unitPrice: '50000.00', hsnSac: '851762', taxRate: '18', warrantyMonths: 36, trackInventory: false,
  }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

const fwLine = (cover: object = {}) => ({ productId: firewall, description: 'Firewall', hsnSac: '851762', isService: false, quantity: '2', unitPrice: '50000.00', taxRate: '18', ...cover });
const invoice = async (lines: object[]) => (await post(admin, '/invoices', { subject: 'Firewalls', entityId, accountId, invoiceDate: today, lines }).expect(201)).body;

describe('coverage on invoice lines', () => {
  it('keeps a warranty on the product and checks the dates on the line', async () => {
    expect((await get(admin, `/products/${firewall}`).expect(200)).body.warrantyMonths).toBe(36);
    const bad = await post(admin, '/invoices', { subject: 'Firewalls', entityId, accountId, invoiceDate: today, lines: [fwLine({ coverageType: 'Warranty', coverageStart: plus(10), coverageEnd: plus(5) })] }).expect(400);
    expect(bad.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'lines.0.coverageEnd' })]));
    const untyped = await post(admin, '/invoices', { subject: 'Firewalls', entityId, accountId, invoiceDate: today, lines: [fwLine({ coverageStart: today })] }).expect(400);
    expect(untyped.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'lines.0.coverageType' })]));
    const quote = await post(admin, '/quotes', { subject: 'x', entityId, accountId, quoteDate: today, lines: [fwLine({ coverageType: 'Warranty', coverageStart: today })] }).expect(400);
    expect(quote.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'lines.0.coverageType' })]));
  });

  it('sets the warranty after issue, prints nothing new on amounts, and lists it in the register', async () => {
    const inv = await invoice([fwLine({ coverageType: 'Warranty' }), { description: 'Installation', hsnSac: '998713', quantity: '1', unitPrice: '5000.00', taxRate: '18' }]);
    expect(inv.lines[0]).toMatchObject({ coverageType: 'Warranty', coverageStart: null, coverageEnd: null });
    expect(inv.lines[1]).toMatchObject({ coverageType: null });
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);

    // Delivered later: the warranty starts then.
    const set = (await patchLine(admin, inv.id, inv.lines[0].id, { coverageType: 'Warranty', coverageStart: plus(-1), coverageEnd: plus(30) }).expect(200)).body;
    expect(set.lines[0]).toMatchObject({ coverageStart: plus(-1), coverageEnd: plus(30), unitPrice: '50000.00' });
    expect(set.grandTotal).toBe(inv.grandTotal);
    await patchLine(admin, inv.id, inv.lines[1].id, { coverageType: 'Support', coverageStart: plus(-400), coverageEnd: plus(-35) }).expect(200);
    expect((await patchLine(admin, inv.id, inv.lines[1].id, { coverageType: null, coverageEnd: plus(1) }).expect(200)).body.lines[1].coverageEnd).toBeNull();
    await patchLine(admin, inv.id, inv.lines[1].id, { coverageType: 'Support', coverageStart: plus(-400), coverageEnd: plus(-35) }).expect(200);
    expect((await patchLine(admin, inv.id, inv.lines[1].id, { coverageType: 'Support', coverageStart: plus(5), coverageEnd: plus(1) }).expect(400)).body.details[0].path).toBe('coverageEnd');

    const timeline = (await get(admin, `/invoices/${inv.id}/timeline`)).body;
    if (Array.isArray(timeline?.items ?? timeline)) expect(JSON.stringify(timeline)).toContain('COVERAGE_CHANGED');

    // A draft never shows; the register reads issued invoices only.
    await invoice([fwLine({ coverageType: 'Warranty', coverageStart: today, coverageEnd: plus(900) })]);

    const reg = (await get(admin, '/reports/coverage').expect(200)).body;
    expect(reg.rows.map((r: { status: string; coverageType: string }) => `${r.coverageType}:${r.status}`)).toEqual(['Support:expired', 'Warranty:due']);
    expect(reg.summary).toMatchObject({ due: 1, expired: 1, active: 0, renewed: 0 });
    expect(reg.rows[1]).toMatchObject({ daysLeft: 30, account: { name: 'Pune Traders' }, invoice: { id: inv.id }, product: { name: 'Firewall' } });

    // Extended warranty on a later invoice renews it.
    const ext = await invoice([fwLine({ coverageType: 'Warranty', coverageStart: plus(31), coverageEnd: plus(31 + 365) })]);
    await post(admin, `/invoices/${ext.id}/issue`, {}).expect(200);
    const after = (await get(admin, '/reports/coverage?status=renewed').expect(200)).body;
    expect(after.rows).toEqual([expect.objectContaining({ coverageType: 'Warranty', status: 'renewed', renewedBy: expect.objectContaining({ invoiceId: ext.id }) })]);
    expect((await get(admin, '/reports/coverage?q=installation').expect(200)).body.rows).toHaveLength(1);
  });

  it('gives a licence line its subscription term as coverage', async () => {
    const m365 = (await post(admin, '/products', { name: 'M365', category: 'Software', priceAnnual: '1000', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
    const inv = await invoice([{ productId: m365, description: 'M365', quantity: '5', unitPrice: '12000.00', taxRate: '18', billingTerm: 'Annual', serviceStart: today }]);
    expect(inv.lines[0]).toMatchObject({ coverageType: 'Subscription', coverageStart: today, coverageEnd: inv.lines[0].termEnd });
  });
});
