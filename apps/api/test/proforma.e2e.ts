import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let accountId: string;
let productId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, body: object, version: number) => w.http().patch(api(path)).set(bearer(u)).set('If-Match', `"${version}"`).send(body);

type Line = { id: string; orderLineId: string | null; productId: string | null; description: string; hsnSac: string | null; isService: boolean; quantity: string; unit: string | null; unitPrice: string; discountPercent: string; taxRate: string };
const asInput = (l: Line, over: Partial<Line> = {}) => {
  const { id: _id, ...rest } = { ...l, ...over };
  return { productId: rest.productId, description: rest.description, hsnSac: rest.hsnSac, isService: rest.isService, quantity: rest.quantity, unit: rest.unit, unitPrice: rest.unitPrice, discountPercent: rest.discountPercent, taxRate: rest.taxRate, orderLineId: rest.orderLineId };
};

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
  productId = (await post(admin, '/products', { name: 'Firewall', category: 'Hardware', unitPrice: '50000.00', hsnSac: '851762', taxRate: '18' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

const order = async () => (await post(admin, '/sales-orders', {
  subject: 'Firewalls', entityId, accountId, orderDate: '2026-12-20',
  lines: [
    { productId, description: 'Firewall', hsnSac: '851762', isService: false, quantity: '5', unitPrice: '50000.00', discountPercent: '10', taxRate: '18' },
    { description: 'Installation', hsnSac: '998713', quantity: '1', unitPrice: '5000.00', taxRate: '18' },
  ],
}).expect(201)).body;

describe('proforma invoices', () => {
  it('goes from a sales order to a numbered proforma and then to one tax invoice', async () => {
    const so = await order();
    const pi = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'PROFORMA' }).expect(201)).body;
    expect(pi).toMatchObject({ invoiceType: 'Proforma', status: 'Draft', salesOrder: { id: so.id } });
    expect(pi.lines.map((l: Line) => l.orderLineId)).toEqual(so.lines.map((l: Line) => l.id));

    // The lines are the order's: the price cannot change, the quantity can go down, nothing new can be added.
    const [fw, inst] = pi.lines as Line[];
    const priced = await patch(admin, `/invoices/${pi.id}`, { lines: [asInput(fw!, { unitPrice: '45000.00' }), asInput(inst!)] }, pi.version).expect(400);
    expect(priced.body.details).toEqual([expect.objectContaining({ path: 'lines.0.unitPrice' })]);
    await patch(admin, `/invoices/${pi.id}`, { lines: [asInput(fw!), asInput(inst!), { description: 'Extra', quantity: '1', unitPrice: '10.00', taxRate: '18' }] }, pi.version).expect(400);
    await patch(admin, `/invoices/${pi.id}`, { lines: [asInput(fw!, { quantity: '6' })] }, pi.version).expect(400);
    const part = (await patch(admin, `/invoices/${pi.id}`, { lines: [asInput(fw!, { quantity: '3' })] }, pi.version).expect(200)).body;
    expect(part.lines).toHaveLength(1);
    expect(part.lines[0].quantity).toBe('3.000');

    // Finalising numbers it from the proforma series; it is not a tax invoice, so no payment.
    const sent = (await post(admin, `/invoices/${pi.id}/issue`, {}).expect(200)).body;
    expect(sent).toMatchObject({ status: 'Sent', number: expect.stringMatching(/^PIMH\//) });
    expect((await post(admin, `/invoices/${pi.id}/confirm-payment`, {}).expect(409)).body.code).toBe('NOT_ISSUED');
    await w.http().get(api(`/invoices/${pi.id}/pdf`)).set(bearer(admin)).expect(200);
    await patch(admin, `/invoices/${pi.id}`, { invoiceType: 'Tax invoice' }, sent.version).expect(409);

    const tax = (await post(admin, `/invoices/${pi.id}/convert`, {}).expect(201)).body;
    expect(tax).toMatchObject({ invoiceType: 'Tax invoice', status: 'Draft', proforma: { id: pi.id }, salesOrder: { id: so.id }, grandTotal: sent.grandTotal });
    expect(tax.lines.map((l: Line) => [l.orderLineId, l.quantity, l.unitPrice])).toEqual([[so.lines[0].id, '3.000', '50000.00']]);
    expect((await get(admin, `/invoices/${pi.id}`).expect(200)).body.status).toBe('Converted');
    expect((await post(admin, `/invoices/${pi.id}/convert`, {}).expect(409)).body.code).toBe('PROFORMA_CLOSED');
    expect((await post(admin, `/invoices/${tax.id}/issue`, {}).expect(200)).body.number).toMatch(/^INVMH\//);

    // The rest of the order: the next invoice takes only what is not billed yet.
    const rest = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect(rest.lines.map((l: Line) => [l.description, l.quantity])).toEqual([['Firewall', '2.000'], ['Installation', '1.000']]);
    await post(admin, `/invoices/${rest.id}/issue`, {}).expect(200);
    expect((await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(409)).body.code).toBe('ORDER_BILLED');
  });

  it('needs a finalised proforma to convert and keeps proformas out of revenue', async () => {
    const so = await order();
    const pi = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'PROFORMA' }).expect(201)).body;
    expect((await post(admin, `/invoices/${pi.id}/convert`, {}).expect(409)).body.code).toBe('PROFORMA_NOT_SENT');
    expect((await post(admin, `/invoices/${pi.id}/email`, { to: ['a@b.in'], subject: 'x', message: 'x' }).expect(409)).body.code).toBe('PROFORMA_NOT_SENT');
    const before = (await get(admin, '/dashboard').expect(200)).body.invoices;
    await post(admin, `/invoices/${pi.id}/issue`, {}).expect(200);
    const after = (await get(admin, '/dashboard').expect(200)).body.invoices;
    expect(after.drafts).toBe(before.drafts);
    expect(after).toEqual(before);
    // A tax invoice cannot be converted, and a cancelled proforma cannot either.
    await post(admin, `/invoices/${pi.id}/cancel`, { reason: 'Customer changed scope' }).expect(200);
    expect((await post(admin, `/invoices/${pi.id}/convert`, {}).expect(409)).body.code).toBe('PROFORMA_CLOSED');
  });
});
