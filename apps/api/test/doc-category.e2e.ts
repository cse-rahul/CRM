import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let accountId: string;
let seat: string;
let setup: string;

const api = (path: string) => `/api/v1${path}`;
const post = (path: string, body: object) => w.http().post(api(path)).set(bearer(admin)).send(body);
const patch = (path: string, version: number, body: object) => w.http().patch(api(path)).set(bearer(admin)).set('If-Match', `"${version}"`).send(body);

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  entityId = (await post('/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post('/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
  seat = (await post('/products', { name: 'M365 seat', category: 'Software', priceMonthly: '1100', priceAnnual: '1000', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
  setup = (await post('/products', { name: 'Setup', category: 'Services', unitPrice: '5000', hsnSac: '998313', taxRate: '18' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

const seatLine = (extra: object = {}) => ({ productId: seat, description: 'M365 seat', quantity: '10', unitPrice: '12000', taxRate: '18', billingTerm: 'Annual', ...extra });
const setupLine = () => ({ productId: setup, description: 'Setup', quantity: '1', unitPrice: '5000', taxRate: '18' });

describe('document category and subscription period', () => {
  let quote: { id: string };

  it('runs every licence line on the quote from the subscription start to its end', async () => {
    const r = await post('/quotes', {
      subject: '3-year M365', entityId, accountId, quoteDate: '2026-03-20', category: 'Software',
      subscriptionStart: '2026-04-01', subscriptionEnd: '2029-03-31',
      lines: [seatLine({ serviceStart: '2026-05-01', termEnd: '2027-04-30' }), setupLine()],
    }).expect(201);
    expect(r.body).toMatchObject({ category: 'Software', subscriptionStart: '2026-04-01', subscriptionEnd: '2029-03-31' });
    expect(r.body.lines[0]).toMatchObject({ serviceStart: '2026-04-01', serviceEnd: '2027-03-31', termEnd: '2029-03-31', taxable: '120000.00' });
    expect(r.body.lines[1]).toMatchObject({ serviceStart: null, termEnd: null });
    quote = r.body;
  });

  it('defaults the period to a year from the document date and checks the end', async () => {
    const r = await post('/quotes', { subject: 'AMC', entityId, accountId, quoteDate: '2026-12-18', category: 'AMC', lines: [seatLine()] }).expect(201);
    expect(r.body).toMatchObject({ subscriptionStart: '2026-12-18', subscriptionEnd: '2027-12-17' });
    expect(r.body.lines[0]).toMatchObject({ serviceStart: '2026-12-18', termEnd: '2027-12-17' });
    const bad = await post('/quotes', {
      subject: 'Bad', entityId, accountId, quoteDate: '2026-12-18', category: 'Software', subscriptionStart: '2027-01-01', subscriptionEnd: '2026-12-31', lines: [],
    }).expect(400);
    expect(bad.body.details[0].path).toBe('subscriptionEnd');
    const hw = await post('/quotes', { subject: 'HW', entityId, accountId, quoteDate: '2026-12-18', category: 'Hardware', subscriptionStart: '2027-01-01', lines: [] }).expect(201);
    expect(hw.body).toMatchObject({ category: 'Hardware', subscriptionStart: null, subscriptionEnd: null });
  });

  it('bills quarterly and half-yearly lines by their own period, only on terms the price book has', async () => {
    const quarterly = (await post('/products', { name: 'Backup seat', category: 'Software', priceQuarterly: '2400', priceAnnual: '2000', billingFrequency: 'Quarterly', taxRate: '18' }).expect(201)).body;
    expect(quarterly).toMatchObject({ unitPrice: '7200.00', billingFrequency: 'Quarterly' });
    const line = (term: string, unitPrice: string) => ({ productId: quarterly.id, description: 'Backup seat', quantity: '2', unitPrice, taxRate: '18', billingTerm: term });
    const r = await post('/quotes', {
      subject: 'Backup', entityId, accountId, quoteDate: '2026-03-20', category: 'Software', subscriptionStart: '2026-04-01', subscriptionEnd: '2027-03-31',
      lines: [line('Quarterly', '7200')],
    }).expect(201);
    expect(r.body.lines[0]).toMatchObject({ billingTerm: 'Quarterly', serviceStart: '2026-04-01', serviceEnd: '2026-06-30', termEnd: '2027-03-31', taxable: '14400.00' });
    const none = await post('/quotes', { subject: 'Backup', entityId, accountId, quoteDate: '2026-03-20', category: 'Software', lines: [line('Half-yearly', '14400')] }).expect(400);
    expect(none.body.details[0]).toMatchObject({ path: 'lines.0.billingTerm' });
    expect(none.body.details[0].message).toMatch(/no half-yearly price/);
  });

  it('carries the period to the order, follows header changes, and gives add-ons the same end date', async () => {
    const so = (await post(`/quotes/${quote.id}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    expect(so).toMatchObject({ category: 'Software', subscriptionStart: '2026-04-01', subscriptionEnd: '2029-03-31' });
    expect(so.lines[0]).toMatchObject({ termEnd: '2029-03-31' });

    // Changing only the header moves the lines too.
    const moved = (await patch(`/sales-orders/${so.id}`, so.version, { subscriptionEnd: '2028-03-31' }).expect(200)).body;
    expect(moved.lines[0]).toMatchObject({ serviceStart: '2026-04-01', termEnd: '2028-03-31' });
    const confirmed = (await patch(`/sales-orders/${so.id}`, moved.version, { status: 'Confirmed' }).expect(200)).body;

    const addOn = (await post(`/sales-orders/${so.id}/add-on`, { effectiveDate: '2026-12-16', items: [{ lineId: so.lines[0].id, quantity: '5' }], confirm: true }).expect(201)).body;
    expect(addOn).toMatchObject({ orderType: 'Add-on', category: 'Software', subscriptionStart: '2026-12-16', subscriptionEnd: '2028-03-31' });
    expect(addOn.lines[0]).toMatchObject({ serviceStart: '2026-12-16', termEnd: '2028-03-31' });

    // Once licences were added, the original period is fixed.
    const locked = await patch(`/sales-orders/${so.id}`, confirmed.version, { subscriptionEnd: '2029-03-31' }).expect(409);
    expect(locked.body.code).toBe('LINES_LOCKED');
  });
});
