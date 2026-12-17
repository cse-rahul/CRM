import { gstinCheckDigit } from '@crm/gst';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;

const KA_VENDOR = (() => { const s = '29AABCV1234K1Z'; return s + gstinCheckDigit(s); })();
const MH_VENDOR = (() => { const s = '27AABCV5678K1Z'; return s + gstinCheckDigit(s); })();

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  const e = await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201);
  entityId = e.body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id, exec.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

describe('modules', () => {
  it('adds subscriptions, vendors, purchase orders and serial numbers to the sidebar', async () => {
    const r = await get(admin, '/meta/modules').expect(200);
    expect(r.body.map((m: { module: string }) => m.module)).toEqual([
      'LEAD', 'CONTACT', 'ACCOUNT', 'DEAL', 'PRODUCT', 'QUOTE', 'SALES_ORDER', 'INVOICE', 'SUBSCRIPTION', 'VENDOR', 'PURCHASE_ORDER', 'ASSET',
    ]);
    const execMods = (await get(exec, '/meta/modules').expect(200)).body.map((m: { module: string }) => m.module);
    expect(execMods).toContain('SUBSCRIPTION');
    expect(execMods).not.toContain('PURCHASE_ORDER');
  });

  it('checks stock and billing settings on products', async () => {
    expect((await post(admin, '/products', { name: 'X', unitPrice: '1', trackSerial: true }).expect(400)).body.details[0].path).toBe('trackSerial');
    expect((await post(admin, '/products', { name: 'X', unitPrice: '1', trackInventory: true }).expect(400)).body.details[0].path).toBe('trackInventory');
    expect((await post(admin, '/products', { name: 'X', unitPrice: '1', billingType: 'Recurring' }).expect(400)).body.details[0].path).toBe('billingFrequency');
    expect((await post(admin, '/products', { name: 'X', unitPrice: '1', billingType: 'Recurring', billingFrequency: 'Quarterly', termMonths: 10 }).expect(400))
      .body.details[0].path).toBe('termMonths');
  });
});

describe('purchasing and stock', () => {
  let laptop: string;
  let cable: string;
  let vendor: string;
  let po: { id: string; lines: { id: string; productId: string }[] };
  let warehouseId: string;

  beforeAll(async () => {
    vendor = (await post(admin, '/vendors', { name: 'Karnataka Distributors', gstin: KA_VENDOR, billingStateCode: '29' }).expect(201)).body.id;
    laptop = (await post(admin, '/products', {
      name: 'Laptop X1', productType: 'GOODS', unitPrice: '80000', purchasePrice: '65000', hsnSac: '8471', taxRate: '18',
      trackInventory: true, trackSerial: true, reorderLevel: '1', preferredVendorId: vendor,
    }).expect(201)).body.id;
    cable = (await post(admin, '/products', {
      name: 'HDMI cable', productType: 'GOODS', unitPrice: '500', purchasePrice: '200', hsnSac: '8544', taxRate: '18', trackInventory: true,
    }).expect(201)).body.id;
    warehouseId = (await get(admin, '/warehouses').expect(200)).body[0].id;
  });

  it('raises a purchase order with IGST from an out-of-state vendor', async () => {
    const r = await post(admin, '/purchase-orders', {
      subject: 'Stock for Q4', vendorId: vendor, entityId, poDate: '2026-12-17',
      lines: [
        { productId: laptop, description: 'Laptop X1', hsnSac: '8471', isService: false, quantity: '3', unitPrice: '65000', taxRate: '18' },
        { productId: cable, description: 'HDMI cable', hsnSac: '8544', isService: false, quantity: '10', unitPrice: '200', taxRate: '18' },
      ],
    }).expect(201);
    expect(r.body).toMatchObject({
      number: 'POMH/2627/00001', status: 'Draft', vendorGstin: KA_VENDOR, vendorStateCode: '29', placeOfSupply: '27', taxMode: 'INTER',
      taxableTotal: '197000.00', igstTotal: '35460.00', grandTotal: '232460.00', warehouse: { id: warehouseId },
    });
    po = r.body;
    expect((await patch(admin, `/purchase-orders/${po.id}`, { status: 'Received' }).expect(400)).body.details[0].path).toBe('status');
  });

  it('works out CGST + SGST for a vendor in our state', async () => {
    const local = (await post(admin, '/vendors', { name: 'Mumbai Supplies', gstin: MH_VENDOR }).expect(201)).body.id;
    const r = await post(admin, '/purchase-orders', {
      subject: 'Local', vendorId: local, entityId, poDate: '2026-12-17',
      lines: [{ description: 'Service', hsnSac: '998313', quantity: '1', unitPrice: '1000', taxRate: '18' }],
    }).expect(201);
    expect(r.body).toMatchObject({ vendorStateCode: '27', taxMode: 'INTRA', cgstTotal: '90.00', sgstTotal: '90.00' });
  });

  it('receives goods in parts, with one serial number per unit', async () => {
    const [laptopLine, cableLine] = po.lines;
    const bad = await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: laptopLine!.id, quantity: '2', serials: ['SN-1'] }] }).expect(400);
    expect(bad.body.details[0].path).toBe('lines.0.serials');
    const over = await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: cableLine!.id, quantity: '11' }] }).expect(400);
    expect(over.body.details[0].message).toMatch(/10\.000 still to receive/);

    const grn = await post(admin, `/purchase-orders/${po.id}/receive`, {
      receivedDate: '2026-12-17',
      lines: [{ lineId: laptopLine!.id, quantity: '2', serials: ['SN-1', 'SN-2'] }, { lineId: cableLine!.id, quantity: '10' }],
    }).expect(201);
    expect(grn.body).toMatchObject({ number: 'GRMH/2627/00001', warehouse: { id: warehouseId } });
    expect((await get(admin, `/purchase-orders/${po.id}`).expect(200)).body).toMatchObject({ status: 'Partially received' });
    expect((await get(admin, `/products/${laptop}`).expect(200)).body.stockOnHand).toBe('2.000');

    const dupe = await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: laptopLine!.id, quantity: '1', serials: ['SN-2'] }] }).expect(409);
    expect(dupe.body.code).toBe('SERIAL_EXISTS');
    await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: laptopLine!.id, quantity: '1', serials: ['SN-3'] }] }).expect(201);
    expect((await get(admin, `/purchase-orders/${po.id}`).expect(200)).body.status).toBe('Received');

    const serials = await get(admin, `/serial-numbers?filter=${encodeURIComponent(JSON.stringify([{ field: 'productId', op: 'eq', value: laptop }]))}&sort=serialNumber`).expect(200);
    expect(serials.body.items.map((s: { serialNumber: string; status: string }) => `${s.serialNumber}:${s.status}`)).toEqual(['SN-1:In stock', 'SN-2:In stock', 'SN-3:In stock']);
    expect((await w.http().delete(api(`/purchase-orders/${po.id}`)).set(bearer(admin)).expect(409)).body.code).toBe('GOODS_RECEIVED');
    expect((await patch(admin, `/purchase-orders/${po.id}`, { lines: [] }).expect(409)).body.code).toBe('LINES_LOCKED');
  });

  it('delivers against a confirmed sales order and follows serials to the customer', async () => {
    const so = await post(admin, '/sales-orders', {
      subject: 'Laptops for Pune', entityId, accountId, orderDate: '2026-12-17',
      lines: [
        { productId: laptop, description: 'Laptop X1', hsnSac: '8471', isService: false, quantity: '2', unitPrice: '80000', taxRate: '18' },
        { productId: cable, description: 'HDMI cable', hsnSac: '8544', isService: false, quantity: '12', unitPrice: '500', taxRate: '18' },
        { description: 'Installation', hsnSac: '998713', quantity: '1', unitPrice: '2000', taxRate: '18' },
      ],
    }).expect(201);
    const [l1, l2] = so.body.lines;
    const deliver = (body: object) => post(admin, `/sales-orders/${so.body.id}/deliver`, body);
    expect((await deliver({ lines: [{ lineId: l1.id, quantity: '1', serials: ['SN-1'] }] }).expect(409)).body.code).toBe('ORDER_NOT_CONFIRMED');
    await patch(admin, `/sales-orders/${so.body.id}`, { status: 'Confirmed' }).expect(200);

    expect((await deliver({ lines: [{ lineId: l2.id, quantity: '12' }] }).expect(422)).body).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { available: '10.000' } });
    expect((await deliver({ lines: [{ lineId: l1.id, quantity: '1', serials: ['SN-9'] }] }).expect(400)).body.details[0].message).toMatch(/Not in stock/);

    const dc = await deliver({ deliveryDate: '2026-12-18', lines: [{ lineId: l1.id, quantity: '2', serials: ['SN-1', 'SN-3'] }, { lineId: l2.id, quantity: '10' }] }).expect(201);
    expect(dc.body.number).toBe('DCMH/2627/00001');
    const sn1 = (await get(admin, `/serial-numbers?q=SN-1`).expect(200)).body.items[0];
    expect(sn1).toMatchObject({ status: 'Delivered', account: { id: accountId, name: 'Pune Traders' }, salesOrder: { id: so.body.id }, deliveredDate: '2026-12-18' });
    expect((await get(admin, `/products/${cable}`).expect(200)).body.stockOnHand).toBe('0.000');
    expect((await get(admin, `/sales-orders/${so.body.id}`).expect(200)).body.status).toBe('Confirmed');

    // Restock two cables with an adjustment, then finish the order.
    await post(admin, '/inventory/adjustments', { productId: cable, quantity: '5', reason: 'Found in store room' }).expect(200);
    await deliver({ lines: [{ lineId: l2.id, quantity: '2' }] }).expect(201);
    expect((await get(admin, `/sales-orders/${so.body.id}`).expect(200)).body.status).toBe('Delivered');
    expect((await get(admin, `/sales-orders/${so.body.id}/deliveries`).expect(200)).body).toHaveLength(2);

    const moves = (await get(admin, `/inventory/movements?productId=${cable}`).expect(200)).body;
    expect(moves.map((m: { kind: string; quantity: string; balance: string }) => `${m.kind} ${m.quantity} → ${m.balance}`)).toEqual([
      'DELIVERY -2.000 → 3.000', 'ADJUSTMENT 5.000 → 5.000', 'DELIVERY -10.000 → 0.000', 'RECEIPT 10.000 → 10.000',
    ]);
  });

  it('adjusts serial-tracked stock unit by unit', async () => {
    await post(admin, '/inventory/adjustments', { productId: laptop, quantity: '1', reason: 'Opening stock', serials: ['SN-10'] }).expect(200);
    const out = await post(admin, '/inventory/adjustments', { productId: laptop, quantity: '-1', reason: 'Dropped', serials: ['SN-2'] }).expect(200);
    expect(out.body[0]).toMatchObject({ productId: laptop, onHand: '1.000', low: true });
    expect((await get(admin, '/serial-numbers?q=SN-2').expect(200)).body.items[0].status).toBe('Damaged');
    expect((await post(admin, '/serial-numbers', { serialNumber: 'X', productId: laptop, status: 'In stock' }).expect(409)).body.code).toBe('USE_STOCK_RECEIPT');
    const summary = (await get(admin, '/inventory/summary').expect(200)).body;
    expect(summary).toMatchObject({ trackedProducts: 2, lowStock: 1, serialsInStock: 1 });
    expect((await get(exec, '/inventory/summary').expect(200)).body.trackedProducts).toBe(2);
    expect((await post(exec, '/inventory/adjustments', { productId: laptop, quantity: '1', reason: 'x', serials: ['Z'] }).expect(403)).body.code).toBe('MODULE_FORBIDDEN');
  });

  it('raises a back-to-back purchase order from a sales order', async () => {
    const so = await post(admin, '/sales-orders', {
      subject: 'One more laptop', entityId, accountId, orderDate: '2026-12-17',
      lines: [{ productId: laptop, description: 'Laptop X1', hsnSac: '8471', isService: false, quantity: '1', unitPrice: '80000', taxRate: '18' }],
    }).expect(201);
    const p = await post(admin, `/sales-orders/${so.body.id}/purchase-order`, {}).expect(201);
    expect(p.body).toMatchObject({ vendor: { id: vendor }, salesOrder: { id: so.body.id }, taxableTotal: '65000.00', status: 'Draft' });
  });
});

describe('licences', () => {
  let annual: string;
  let order: { id: string; lines: { id: string }[] };
  let subId: string;

  beforeAll(async () => {
    annual = (await post(admin, '/products', {
      name: 'Microsoft 365 Business Standard', unitPrice: '12000', hsnSac: '997331', taxRate: '18',
      billingType: 'Recurring', billingFrequency: 'Yearly', termMonths: 12, reductionPolicy: 'WINDOW_THEN_RENEWAL',
    }).expect(201)).body.id;
  });

  it('starts a subscription per recurring line when the order is confirmed', async () => {
    const r = await post(exec, '/sales-orders', {
      subject: 'M365 for Pune', entityId, accountId: (await post(exec, '/accounts', { name: 'Exec Co', billingStateCode: '27' }).expect(201)).body.id,
      orderDate: '2026-03-26',
      lines: [{ productId: annual, description: 'M365 Business Standard', hsnSac: '997331', quantity: '10', unitPrice: '12000', taxRate: '18', serviceStart: '2026-03-26' }],
    }).expect(201);
    expect(r.body.lines[0]).toMatchObject({ serviceStart: '2026-03-26', serviceEnd: '2027-03-25', termEnd: '2027-03-25', taxable: '120000.00' });
    order = r.body;
    await patch(exec, `/sales-orders/${order.id}`, { status: 'Confirmed' }).expect(200);
    const subs = (await get(exec, `/sales-orders/${order.id}/subscriptions`).expect(200)).body;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      quantity: '10.000', unitPrice: '12000.00', billingFrequency: 'Yearly', termStart: '2026-03-26', termEnd: '2027-03-25',
      nextBillingDate: null, owner: { id: exec.id }, salesOrder: { id: order.id },
    });
    subId = subs[0].id;
    expect((await patch(exec, `/sales-orders/${order.id}`, { lines: [] }).expect(409)).body.code).toBe('LINES_LOCKED');
  });

  it('previews 5 more licences, 100 of 365 days, at the same price (design pack acceptance test)', async () => {
    const r = await post(exec, '/subscriptions/add-on/preview', { effectiveDate: '2026-12-16', items: [{ subscriptionId: subId, quantity: '5' }] }).expect(200);
    expect(r.body.items[0]).toMatchObject({
      currentQuantity: '10.000', newQuantity: '15.000', unitPrice: '12000.00', periodStart: '2026-03-26', periodEnd: '2027-03-25',
      days: 100, periodDays: 365, amount: '16438.36', laterPeriods: 0,
    });
    const out = await post(exec, '/subscriptions/add-on/preview', { effectiveDate: '2027-04-01', items: [{ subscriptionId: subId, quantity: '5' }] }).expect(422);
    expect(out.body.code).toBe('SERVICE_OUTSIDE_TERM');
  });

  it('creates a co-terminus add-on order and adds the licences when confirmed', async () => {
    const r = await post(exec, '/subscriptions/add-on', {
      effectiveDate: '2026-12-16', salesOrderId: order.id, items: [{ subscriptionId: subId, quantity: '5' }], confirm: true,
    }).expect(201);
    expect(r.body).toMatchObject({
      orderType: 'Add-on', parentOrder: { id: order.id }, status: 'Confirmed', taxMode: 'INTRA',
      taxableTotal: '16438.36', cgstTotal: '1479.45', sgstTotal: '1479.45', grandTotal: '19397.26',
    });
    expect(r.body.lines[0]).toMatchObject({
      subscriptionId: subId, unitPrice: '12000.00', quantity: '5.000', serviceStart: '2026-12-16', serviceEnd: '2027-03-25',
      prorata: { days: 100, periodDays: 365, amount: '16438.36' },
    });
    const sub = (await get(exec, `/subscriptions/${subId}`).expect(200)).body;
    expect(sub.quantity).toBe('15.000');
    expect(sub.changes.map((c: { kind: string; qtyAfter: string }) => `${c.kind} ${c.qtyAfter}`)).toEqual(['NEW 10.000', 'ADD 15.000']);
    expect(sub.schedule).toHaveLength(1);

    // Confirming again does not add twice; the invoice keeps the pro-rata amount.
    await patch(exec, `/sales-orders/${r.body.id}`, { status: 'Draft' }).expect(200);
    await patch(exec, `/sales-orders/${r.body.id}`, { status: 'Confirmed' }).expect(200);
    expect((await get(exec, `/subscriptions/${subId}`).expect(200)).body.quantity).toBe('15.000');
    const inv = await post(admin, `/sales-orders/${r.body.id}/convert`, { to: 'INVOICE' }).expect(201);
    expect(inv.body).toMatchObject({ taxableTotal: '16438.36', grandTotal: '19397.26' });
  });

  it('keeps price and terms fixed after the start', async () => {
    const r = await patch(admin, `/subscriptions/${subId}`, { quantity: '20' }).expect(409);
    expect(r.body).toMatchObject({ code: 'SUBSCRIPTION_TERMS_FIXED', details: { fields: ['quantity'] } });
    await patch(admin, `/subscriptions/${subId}`, { notes: 'Renewal due in March' }).expect(200);
  });

  it('bills monthly licences per period and pro-rates add-ons to the month end', async () => {
    const monthly = (await post(admin, '/products', {
      name: 'Backup seat', unitPrice: '1000', hsnSac: '997331', taxRate: '18', billingType: 'Recurring', billingFrequency: 'Monthly', termMonths: 12,
    }).expect(201)).body.id;
    const so = await post(admin, '/sales-orders', {
      subject: 'Backup', entityId, accountId, orderDate: '2026-12-01', status: 'Confirmed',
      lines: [{ productId: monthly, description: 'Backup seat', quantity: '4', unitPrice: '1000', taxRate: '18', serviceStart: '2026-12-01' }],
    }).expect(201);
    expect(so.body.lines[0]).toMatchObject({ serviceEnd: '2026-12-31', termEnd: '2027-11-30', taxable: '4000.00' });
    const sub = (await get(admin, `/sales-orders/${so.body.id}/subscriptions`).expect(200)).body[0];
    expect(sub).toMatchObject({ currentPeriodStart: '2026-12-01', currentPeriodEnd: '2026-12-31', nextBillingDate: '2027-01-01' });

    const addOn = await post(admin, '/subscriptions/add-on', { effectiveDate: '2026-12-16', items: [{ subscriptionId: sub.id, quantity: '2' }], confirm: true }).expect(201);
    expect(addOn.body.lines[0]).toMatchObject({ serviceEnd: '2026-12-31', taxable: '1032.26', prorata: { days: 16, periodDays: 31 } });

    const jan = await post(admin, `/subscriptions/${sub.id}/bill-next`, {}).expect(201);
    expect(jan.body).toMatchObject({ status: 'Draft', taxableTotal: '6000.00', subject: expect.stringContaining('2027-01-01 to 2027-01-31') });
    const after = (await get(admin, `/subscriptions/${sub.id}`).expect(200)).body;
    expect(after).toMatchObject({ currentPeriodStart: '2027-01-01', nextBillingDate: '2027-02-01' });
    expect(after.schedule.slice(0, 3).map((p: { state: string }) => p.state)).toEqual(['Billed', 'Current', 'Upcoming']);
    expect(after.schedule[1].invoice.id).toBe(jan.body.id);

    const run = await post(admin, '/subscriptions/billing-run', { asOf: '2027-02-01' }).expect(200);
    expect(run.body.invoiced).toBe(1);
    expect((await post(admin, '/subscriptions/billing-run', { asOf: '2027-02-01' }).expect(200)).body.invoiced).toBe(0);
  });
});
