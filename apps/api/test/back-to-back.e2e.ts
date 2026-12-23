import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let accountId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

describe('purchase orders from a sales order', () => {
  it('suggests vendors and prices, makes one order per vendor and never buys a line twice', async () => {
    const dell = (await post(admin, '/vendors', { name: 'Dell India', billingStateCode: '27' }).expect(201)).body.id;
    const redington = (await post(admin, '/vendors', { name: 'Redington', billingStateCode: '27' }).expect(201)).body.id;
    const laptop = (await post(admin, '/products', { name: 'Latitude 5450', category: 'Hardware', unitPrice: '90000.00', purchasePrice: '80000.00', hsnSac: '847130', taxRate: '18', preferredVendorId: dell }).expect(201)).body.id;
    const mouse = (await post(admin, '/products', { name: 'Wireless mouse', category: 'Hardware', unitPrice: '1500.00', hsnSac: '847160', taxRate: '18' }).expect(201)).body.id;
    // An earlier purchase of the mouse from Redington sets its suggested vendor and price.
    await post(admin, '/purchase-orders', {
      subject: 'Stock', entityId, vendorId: redington, poDate: '2026-11-01',
      lines: [{ productId: mouse, description: 'Wireless mouse', isService: false, quantity: '10', unitPrice: '1000.00', discountPercent: '10', taxRate: '18' }],
    }).expect(201);
    const so = (await post(admin, '/sales-orders', {
      subject: 'Laptops', entityId, accountId, orderDate: '2026-12-20',
      lines: [
        { productId: laptop, description: 'Latitude 5450', isService: false, quantity: '5', unitPrice: '90000.00', discountPercent: '10', taxRate: '18' },
        { productId: mouse, description: 'Wireless mouse', isService: false, quantity: '5', unitPrice: '1500.00', taxRate: '18' },
      ],
    }).expect(201)).body;
    const [laptopLine, mouseLine] = so.lines as { id: string }[];

    const plan = (await get(admin, `/sales-orders/${so.id}/purchase-plan`).expect(200)).body;
    expect(plan.lines).toEqual([
      expect.objectContaining({ lineId: laptopLine!.id, remaining: '5', salePrice: '81000.00', purchasePrice: '80000.00', vendor: { id: dell, name: 'Dell India', source: 'PREFERRED' }, vendorPrices: [] }),
      expect.objectContaining({
        lineId: mouseLine!.id, remaining: '5', vendor: { id: redington, name: 'Redington', source: 'LAST_PURCHASE' },
        vendorPrices: [expect.objectContaining({ vendorId: redington, unitPrice: '900.00', poDate: '2026-11-01' })],
      }),
    ]);

    const made = (await post(admin, `/sales-orders/${so.id}/purchase-orders`, {
      orders: [
        { vendorId: dell, lines: [{ lineId: laptopLine!.id, quantity: '3', unitPrice: '79500.00' }] },
        { vendorId: redington, lines: [{ lineId: mouseLine!.id, quantity: '5', unitPrice: '900.00' }] },
      ],
    }).expect(201)).body;
    expect(made.map((m: { vendorId: string }) => m.vendorId)).toEqual([dell, redington]);
    const po = (await get(admin, `/purchase-orders/${made[0].id}`).expect(200)).body;
    expect(po).toMatchObject({ salesOrder: { id: so.id }, vendor: { id: dell } });
    expect(po.lines[0]).toMatchObject({ quantity: '3.000', unitPrice: '79500.00', salesOrderLineId: laptopLine!.id });

    const after = (await get(admin, `/sales-orders/${so.id}/purchase-plan`).expect(200)).body.lines;
    expect(after.map((l: { ordered: string; remaining: string }) => [l.ordered, l.remaining])).toEqual([['3', '2'], ['5', '0']]);
    const over = await post(admin, `/sales-orders/${so.id}/purchase-orders`, { orders: [{ vendorId: dell, lines: [{ lineId: laptopLine!.id, quantity: '3', unitPrice: '79500.00' }] }] }).expect(400);
    expect(over.body.message).toMatch(/only 2 left to buy/);

    // A cancelled purchase order gives its quantity back.
    await w.db.tx((tx) => tx.purchaseOrder.update({ where: { id: made[1].id }, data: { status: 'Cancelled' } }), { tenantId: w.tenant.tenantId });
    expect((await get(admin, `/sales-orders/${so.id}/purchase-plan`).expect(200)).body.lines[1].remaining).toBe('5');
  });

  it('refuses lines of another order and the same vendor twice', async () => {
    const v = (await post(admin, '/vendors', { name: 'Ingram', billingStateCode: '27' }).expect(201)).body.id;
    const mk = async () => (await post(admin, '/sales-orders', {
      subject: 'X', entityId, accountId, orderDate: '2026-12-20',
      lines: [{ description: 'Router', isService: false, quantity: '2', unitPrice: '5000.00', taxRate: '18' }],
    }).expect(201)).body;
    const a = await mk();
    const b = await mk();
    await post(admin, `/sales-orders/${a.id}/purchase-orders`, { orders: [{ vendorId: v, lines: [{ lineId: b.lines[0].id, quantity: '1', unitPrice: '1' }] }] }).expect(400);
    await post(admin, `/sales-orders/${a.id}/purchase-orders`, {
      orders: [{ vendorId: v, lines: [{ lineId: a.lines[0].id, quantity: '1', unitPrice: '1' }] }, { vendorId: v, lines: [{ lineId: a.lines[0].id, quantity: '1', unitPrice: '1' }] }],
    }).expect(400);
    // A purchase order line cannot point at another sales order's line.
    await post(admin, '/purchase-orders', {
      subject: 'Bad', entityId, vendorId: v, salesOrderId: a.id, poDate: '2026-12-20',
      lines: [{ description: 'Router', quantity: '1', unitPrice: '1.00', taxRate: '18', salesOrderLineId: b.lines[0].id }],
    }).expect(400);
  });

  it('reports sales, cost and margin per vendor through the lines bought for each order', async () => {
    const hp = (await post(admin, '/vendors', { name: 'HP India', billingStateCode: '27' }).expect(201)).body.id;
    const printer = (await post(admin, '/products', { name: 'LaserJet', category: 'Hardware', unitPrice: '20000.00', purchasePrice: '15000.00', hsnSac: '844332', taxRate: '18' }).expect(201)).body.id;
    const toner = (await post(admin, '/products', { name: 'Toner', category: 'Hardware', unitPrice: '3000.00', purchasePrice: '2000.00', hsnSac: '844399', taxRate: '18', preferredVendorId: hp }).expect(201)).body.id;
    const cable = (await post(admin, '/products', { name: 'USB cable', category: 'Hardware', unitPrice: '200.00', hsnSac: '854442', taxRate: '18' }).expect(201)).body.id;
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const so = (await post(admin, '/sales-orders', {
      subject: 'Printers', entityId, accountId, orderDate: today,
      lines: [
        { productId: printer, description: 'LaserJet', isService: false, quantity: '2', unitPrice: '20000.00', taxRate: '18' },
        { productId: toner, description: 'Toner', isService: false, quantity: '4', unitPrice: '3000.00', taxRate: '18' },
        { productId: cable, description: 'USB cable', isService: false, quantity: '2', unitPrice: '200.00', taxRate: '18' },
      ],
    }).expect(201)).body;
    const [po] = (await post(admin, `/sales-orders/${so.id}/purchase-orders`, { orders: [{ vendorId: hp, lines: [{ lineId: so.lines[0].id, quantity: '2', unitPrice: '14000.00' }] }] }).expect(201)).body;
    await w.db.tx((tx) => tx.purchaseOrder.update({ where: { id: po.id }, data: { status: 'Issued' } }), { tenantId: w.tenant.tenantId });
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    await post(admin, `/invoices/${inv.id}/issue`, { invoiceDate: today }).expect(200);

    const r = (await get(admin, '/reports/vendors?period=today').expect(200)).body;
    const by = Object.fromEntries(r.vendors.map((v: { name: string }) => [v.name, v]));
    // Printers bought from HP at 14,000; toner credited to HP as its preferred vendor at the 2,000 purchase price.
    expect(by['HP India']).toMatchObject({
      purchases: '28000.00', purchaseOrders: 1, openPurchaseOrders: 1, sales: '52000.00', units: '6', cost: '36000.00', margin: '16000.00', marginPercent: '30.8', costEstimated: true,
    });
    expect(by['HP India'].topProducts.map((p: { name: string }) => p.name)).toEqual(['LaserJet', 'Toner']);
    expect(by['No vendor']).toMatchObject({ vendorId: null, sales: '400.00', cost: '0.00' });
    expect((await get(admin, '/reports/vendors?period=yesterday').expect(200)).body.vendors.find((v: { name: string }) => v.name === 'HP India')).toBeUndefined();
    await get(admin, '/reports/vendors?from=2026-02-01&to=2026-01-01').expect(400);
    // One vendor, month by month, for its dashboard: this month holds today's buying and selling.
    const trend = (await get(admin, `/reports/vendors/trend?vendorId=${by['HP India'].vendorId}&months=3`).expect(200)).body;
    expect(trend.months).toHaveLength(3);
    expect(trend.months[2]).toMatchObject({ purchases: '28000.00', sales: '52000.00', margin: '16000.00' });
    expect(trend.months[0]).toMatchObject({ purchases: '0.00', sales: '0.00' });
  });
});
