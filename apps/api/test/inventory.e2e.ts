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
  it('adds vendors, purchase orders and serial numbers to the sidebar', async () => {
    const r = await get(admin, '/meta/modules').expect(200);
    expect(r.body.map((m: { module: string }) => m.module)).toEqual([
      'LEAD', 'CONTACT', 'ACCOUNT', 'DEAL', 'PRODUCT', 'QUOTE', 'SALES_ORDER', 'INVOICE', 'VENDOR', 'PURCHASE_ORDER', 'ASSET', 'TASK', 'MEETING', 'CALL',
    ]);
    const execMods = (await get(exec, '/meta/modules').expect(200)).body.map((m: { module: string }) => m.module);
    expect(execMods).toContain('ASSET');
    expect(execMods).not.toContain('PURCHASE_ORDER');
  });

  it('checks stock and billing settings on products', async () => {
    const bad = async (body: object) => (await post(admin, '/products', { name: 'X', ...body }).expect(400)).body.details[0].path;
    expect(await bad({ unitPrice: '1', trackInventory: false, trackSerial: true })).toBe('trackSerial');
    expect(await bad({ category: 'Services', unitPrice: '1', trackInventory: true })).toBe('trackInventory');
    expect(await bad({ category: 'Hardware' })).toBe('unitPrice');
    expect(await bad({ category: 'Software' })).toBe('priceAnnual');
    expect(await bad({ category: 'AMC', billingFrequency: 'Monthly', priceAnnual: '100' })).toBe('priceMonthly');
    expect(await bad({ category: 'Software', priceAnnual: '100', termMonths: 10 })).toBe('termMonths');
    expect(await bad({ category: 'Software', priceQuarterly: '100', termMonths: 4 })).toBe('termMonths');
    expect(await bad({ category: 'Software', priceAnnual: '-1' })).toBe('priceAnnual');
    expect(await bad({ category: 'Software', priceAnnual: '100', billingFrequency: 'Weekly' })).toBe('billingFrequency');
    // The category sets GST supply type, billing and stock tracking.
    const hw = (await post(admin, '/products', { name: 'Router', unitPrice: '5000' }).expect(201)).body;
    expect(hw).toMatchObject({ category: 'Hardware', productType: 'GOODS', billingType: 'One-time', trackInventory: true });
    await w.http().delete(api(`/products/${hw.id}`)).set(bearer(admin)).expect(204);
    const sw = (await post(admin, '/products', { name: 'CRM seat', category: 'Software', priceMonthly: '500', priceQuarterly: '480', priceAnnual: '450', trackInventory: false }).expect(201)).body;
    expect(sw).toMatchObject({ productType: 'SERVICE', billingType: 'Recurring', billingFrequency: 'Annual', unitPrice: '5400.00', termMonths: 12, trackInventory: false });
    expect((await patch(admin, `/products/${sw.id}`, { billingFrequency: 'Monthly' }).expect(200)).body).toMatchObject({ unitPrice: '500.00', billingFrequency: 'Monthly' });
    // Price book: the rate is per user per month; a quarterly line is 3 months of it.
    expect((await patch(admin, `/products/${sw.id}`, { billingFrequency: 'Quarterly' }).expect(200)).body).toMatchObject({ unitPrice: '1440.00', billingFrequency: 'Quarterly' });
    expect((await patch(admin, `/products/${sw.id}`, { billingFrequency: 'Half-yearly' }).expect(400)).body.details[0].path).toBe('priceHalfYearly');
    const svc = (await post(admin, '/products', { name: 'Installation', category: 'Services', unitPrice: '2000' }).expect(201)).body;
    expect(svc).toMatchObject({ productType: 'SERVICE', billingType: 'One-time', trackInventory: false, priceMonthly: null, priceAnnual: null });
  });
});

describe('units', () => {
  it('keeps numbers out of the unit: a product refuses one, a line drops it', async () => {
    const bad = await post(admin, '/products', { name: 'Mouse', category: 'Hardware', unitPrice: '500', taxRate: '18', unit: '1' }).expect(400);
    expect(bad.body.details[0].path).toBe('unit');
    const mouse = (await post(admin, '/products', { name: 'Mouse', category: 'Hardware', unitPrice: '500', taxRate: '18', unit: 'Nos', trackInventory: false }).expect(201)).body;
    expect(mouse.unit).toBe('Nos');
    const q = await post(admin, '/quotes', {
      subject: 'Mice', entityId, accountId, quoteDate: '2026-12-18', validUntil: '2027-01-17',
      lines: [
        { productId: mouse.id, description: 'Mouse', hsnSac: '8471', isService: false, quantity: '5', unit: '1', unitPrice: '500', taxRate: '18' },
        { productId: mouse.id, description: 'Mouse', hsnSac: '8471', isService: false, quantity: '2', unit: 'Nos', unitPrice: '500', taxRate: '18' },
      ],
    }).expect(201);
    expect(q.body.lines.map((l: { unit: string | null }) => l.unit)).toEqual([null, 'Nos']);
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
      name: 'Laptop X1', category: 'Hardware', unitPrice: '80000', purchasePrice: '65000', hsnSac: '8471', taxRate: '18',
      trackInventory: true, trackSerial: true, reorderLevel: '1', preferredVendorId: vendor,
    }).expect(201)).body.id;
    cable = (await post(admin, '/products', {
      name: 'HDMI cable', category: 'Hardware', unitPrice: '500', purchasePrice: '200', hsnSac: '8544', taxRate: '18', trackInventory: true,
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

    // A paste can be checked before receiving: which serials this product already has.
    const check = await post(admin, '/inventory/serials/check', { productId: laptop, serials: ['SN-2', ' SN-9 ', 'SN-1', 'SN-2'] }).expect(200);
    expect(check.body.taken.map((t: { serialNumber: string }) => t.serialNumber).sort()).toEqual(['SN-1', 'SN-2']);
    expect((await post(admin, '/inventory/serials/check', { productId: cable, serials: ['SN-1'] }).expect(200)).body).toEqual({ taken: [] });
    const dupe = await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: laptopLine!.id, quantity: '1', serials: ['SN-2'] }] }).expect(409);
    expect(dupe.body.code).toBe('SERIAL_EXISTS');
    await post(admin, `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: laptopLine!.id, quantity: '1', serials: ['SN-3'] }] }).expect(201);
    expect((await get(admin, `/purchase-orders/${po.id}`).expect(200)).body.status).toBe('Received');

    const serials = await get(admin, `/serial-numbers?filter=${encodeURIComponent(JSON.stringify([{ field: 'productId', op: 'eq', value: laptop }]))}&sort=serialNumber`).expect(200);
    expect(serials.body.items.map((s: { serialNumber: string; status: string }) => `${s.serialNumber}:${s.status}`)).toEqual(['SN-1:In stock', 'SN-2:In stock', 'SN-3:In stock']);
    // In stock, oldest receipt first, each with the receipt, order and vendor it came from.
    const avail = (await get(admin, `/inventory/serials/available?productId=${laptop}&salesOrderId=${po.id}`).expect(200)).body;
    expect(avail.map((s: { serialNumber: string }) => s.serialNumber)).toEqual(['SN-1', 'SN-2', 'SN-3']);
    expect(avail[0]).toMatchObject({
      goodsReceipt: { number: 'GRMH/2627/00001' }, purchaseOrder: { number: 'POMH/2627/00001' }, vendor: 'Karnataka Distributors',
      receivedDate: '2026-12-17', forOrder: false,
    });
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

    // Delivered is set by deliveries, which take the goods and serials out of stock; not by hand while goods are open.
    expect((await patch(admin, `/sales-orders/${so.body.id}`, { status: 'Delivered' }).expect(409)).body.code).toBe('DELIVER_GOODS');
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
    // Received on that purchase order, the serial is marked for this sales order, so its delivery can take it.
    await post(admin, `/purchase-orders/${p.body.id}/receive`, { receivedDate: '2026-12-18', lines: [{ lineId: p.body.lines[0].id, quantity: '1', serials: ['SN-B2B'] }] }).expect(201);
    const avail = (await get(admin, `/inventory/serials/available?productId=${laptop}&salesOrderId=${so.body.id}`).expect(200)).body;
    expect(avail.find((x: { serialNumber: string }) => x.serialNumber === 'SN-B2B')).toMatchObject({ forOrder: true, receivedDate: '2026-12-18' });
    expect(avail.filter((x: { forOrder: boolean }) => x.forOrder)).toHaveLength(1);
  });
});

describe('stock out on the invoice', () => {
  let router: string;
  let cord: string;

  beforeAll(async () => {
    router = (await post(admin, '/products', {
      name: 'Router R1', category: 'Hardware', unitPrice: '5000', purchasePrice: '3500', hsnSac: '8517', taxRate: '18', trackInventory: true, trackSerial: true,
    }).expect(201)).body.id;
    cord = (await post(admin, '/products', {
      name: 'Patch cord', category: 'Hardware', unitPrice: '100', purchasePrice: '40', hsnSac: '8544', taxRate: '18', trackInventory: true,
    }).expect(201)).body.id;
    await post(admin, '/inventory/adjustments', { productId: router, quantity: '4', reason: 'Opening stock', serials: ['R-1', 'R-2', 'R-3', 'R-4'] }).expect(200);
    await post(admin, '/inventory/adjustments', { productId: cord, quantity: '10', reason: 'Opening stock' }).expect(200);
  });
  afterAll(async () => { await patch(admin, '/admin/inventory-settings', { stockOutOn: 'DELIVERY' }).expect(200); });

  it('is a setting for administrators, delivery by default', async () => {
    expect((await get(admin, '/admin/inventory-settings').expect(200)).body).toEqual({ stockOutOn: 'DELIVERY' });
    await get(exec, '/admin/inventory-settings').expect(403);
    await patch(admin, '/admin/inventory-settings', { stockOutOn: 'SOMETIMES' }).expect(400);
  });

  it('takes what a challan has not delivered out of stock when the invoice is issued, and puts it back on cancel', async () => {
    const so = (await post(admin, '/sales-orders', {
      subject: 'Routers for Pune', entityId, accountId, orderDate: '2026-12-17',
      lines: [
        { productId: router, description: 'Router R1', hsnSac: '8517', isService: false, quantity: '3', unitPrice: '5000', taxRate: '18' },
        { productId: cord, description: 'Patch cord', hsnSac: '8544', isService: false, quantity: '6', unitPrice: '100', taxRate: '18' },
        { description: 'Setup', hsnSac: '998713', quantity: '1', unitPrice: '1000', taxRate: '18' },
      ],
    }).expect(201)).body;
    await patch(admin, `/sales-orders/${so.id}`, { status: 'Confirmed' }).expect(200);
    // One router goes on a delivery challan while stock still leaves on delivery.
    await post(admin, `/sales-orders/${so.id}/deliver`, { deliveryDate: '2026-12-18', lines: [{ lineId: so.lines[0].id, quantity: '1', serials: ['R-1'] }] }).expect(201);

    await patch(admin, '/admin/inventory-settings', { stockOutOn: 'INVOICE' }).expect(200);
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    const plan = (await get(admin, `/invoices/${inv.id}/stock`).expect(200)).body;
    expect(plan).toMatchObject({ mode: 'INVOICE', salesOrderId: so.id, warehouse: null });
    expect(plan.toShip.map((l: { product: string; quantity: string; trackSerial: boolean }) => `${l.product} ${l.quantity} ${l.trackSerial}`)).toEqual(['Router R1 2.000 true', 'Patch cord 6.000 false']);
    const routerLine = plan.toShip[0].lineId;

    // Serial-tracked goods need their serials; nothing is issued without them.
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(400);
    await post(admin, `/invoices/${inv.id}/issue`, { lines: [{ lineId: routerLine, serials: ['R-1', 'R-2'] }] }).expect(400);
    expect((await get(admin, `/invoices/${inv.id}`).expect(200)).body).toMatchObject({ status: 'Draft', number: null });

    const issued = await post(admin, `/invoices/${inv.id}/issue`, { invoiceDate: '2026-12-18', lines: [{ lineId: routerLine, serials: ['R-3', 'R-2'] }] }).expect(200);
    expect(issued.body.status).toBe('Issued');
    expect((await get(admin, `/products/${router}`).expect(200)).body.stockOnHand).toBe('1.000');
    expect((await get(admin, `/products/${cord}`).expect(200)).body.stockOnHand).toBe('4.000');
    expect((await get(admin, `/sales-orders/${so.id}`).expect(200)).body.status).toBe('Delivered');
    expect((await get(admin, '/serial-numbers?q=R-3').expect(200)).body.items[0]).toMatchObject({ status: 'Delivered', account: { id: accountId }, invoice: { id: inv.id } });
    const cordMoves = (await get(admin, `/inventory/movements?productId=${cord}`).expect(200)).body;
    expect(cordMoves[0]).toMatchObject({ kind: 'INVOICE', quantity: '-6.000', refNumber: issued.body.number });

    // The invoice shows every serial the customer got: from the challan and from itself.
    const after = (await get(admin, `/invoices/${inv.id}/stock`).expect(200)).body;
    expect(after.toShip).toEqual([]);
    expect(after.warehouse).not.toBeNull();
    expect(after.serials).toHaveLength(1);
    expect(after.serials[0].sources.map((x: { kind: string; serials: string[] }) => `${x.kind}:${x.serials.join(',')}`)).toEqual(['INVOICE:R-3,R-2', 'DELIVERY:R-1']);

    // Cancelling puts the goods and serials back, and the order is open again.
    await post(admin, `/invoices/${inv.id}/cancel`, { reason: 'Wrong customer' }).expect(200);
    expect((await get(admin, `/products/${router}`).expect(200)).body.stockOnHand).toBe('3.000');
    expect((await get(admin, `/products/${cord}`).expect(200)).body.stockOnHand).toBe('10.000');
    expect((await get(admin, '/serial-numbers?q=R-3').expect(200)).body.items[0]).toMatchObject({ status: 'In stock', invoice: null });
    const order = (await get(admin, `/sales-orders/${so.id}`).expect(200)).body;
    expect(order.status).toBe('Confirmed');
    expect(order.lines.map((l: { deliveredQty: string }) => l.deliveredQty)).toEqual(['1.000', '0.000', '0.000']);
    expect((await get(admin, `/inventory/movements?productId=${cord}`).expect(200)).body[0]).toMatchObject({ kind: 'RETURN', quantity: '6.000' });
  });

  it('leaves stock to delivery challans in delivery mode', async () => {
    await patch(admin, '/admin/inventory-settings', { stockOutOn: 'DELIVERY' }).expect(200);
    const so = (await post(admin, '/sales-orders', {
      subject: 'One cord', entityId, accountId, orderDate: '2026-12-17',
      lines: [{ productId: cord, description: 'Patch cord', hsnSac: '8544', isService: false, quantity: '1', unitPrice: '100', taxRate: '18' }],
    }).expect(201)).body;
    await patch(admin, `/sales-orders/${so.id}`, { status: 'Confirmed' }).expect(200);
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect((await get(admin, `/invoices/${inv.id}/stock`).expect(200)).body).toMatchObject({ mode: 'DELIVERY', toShip: [] });
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);
    expect((await get(admin, `/products/${cord}`).expect(200)).body.stockOnHand).toBe('10.000');
  });
});

describe('licences', () => {
  let annual: string;
  let order: { id: string; lines: { id: string }[] };
  let lineId: string;

  beforeAll(async () => {
    annual = (await post(admin, '/products', {
      name: 'Microsoft 365 Business Standard', category: 'Software', priceAnnual: '1000', priceMonthly: '1100', hsnSac: '997331', taxRate: '18',
    }).expect(201)).body.id;
  });

  it('sells licences as an order line with a service period and end date', async () => {
    const r = await post(exec, '/sales-orders', {
      subject: 'M365 for Pune', entityId, accountId: (await post(exec, '/accounts', { name: 'Exec Co', billingStateCode: '27' }).expect(201)).body.id,
      orderDate: '2026-03-26',
      lines: [{ productId: annual, description: 'M365 Business Standard', hsnSac: '997331', quantity: '10', unitPrice: '12000', taxRate: '18', serviceStart: '2026-03-26' }],
    }).expect(201);
    expect(r.body.lines[0]).toMatchObject({ serviceStart: '2026-03-26', serviceEnd: '2027-03-25', termEnd: '2027-03-25', taxable: '120000.00' });
    order = r.body;
    lineId = order.lines[0]!.id;
    // Not before the order is confirmed.
    const early = await post(exec, `/sales-orders/${order.id}/add-on/preview`, { effectiveDate: '2026-12-16', items: [{ lineId, quantity: '5' }] }).expect(422);
    expect(early.body.code).toBe('ORDER_NOT_CONFIRMED');
    await patch(exec, `/sales-orders/${order.id}`, { status: 'Confirmed' }).expect(200);
    const pos = (await get(exec, `/sales-orders/${order.id}/licences`).expect(200)).body;
    expect(pos.lines).toHaveLength(1);
    expect(pos.lines[0]).toMatchObject({ lineId, quantity: '10.000', added: '0.000', current: '10.000', unitPrice: '12000.00', termEnd: '2027-03-25', billingFrequency: 'Annual' });
    expect(order.lines[0]).toMatchObject({ billingTerm: 'Annual' });
  });

  it('previews 5 more licences at the same price: ₹12,000 × 100/365 days each', async () => {
    const r = await post(exec, `/sales-orders/${order.id}/add-on/preview`, { effectiveDate: '2026-12-16', items: [{ lineId, quantity: '5' }] }).expect(200);
    expect(r.body.items[0]).toMatchObject({
      currentQuantity: '10.000', newQuantity: '15.000', unitPrice: '12000.00', periodStart: '2026-03-26', periodEnd: '2027-03-25',
      days: 100, periodDays: 365, perUnit: '3287.67', amount: '16438.35', termEnd: '2027-03-25',
    });
    const out = await post(exec, `/sales-orders/${order.id}/add-on/preview`, { effectiveDate: '2027-04-01', items: [{ lineId, quantity: '5' }] }).expect(400);
    expect(out.body.code).toBe('VALIDATION_FAILED');
  });

  it('creates a co-terminous add-on order from the same sales order and invoices it pro rata', async () => {
    const r = await post(exec, `/sales-orders/${order.id}/add-on`, { effectiveDate: '2026-12-16', items: [{ lineId, quantity: '5' }], confirm: true }).expect(201);
    expect(r.body).toMatchObject({
      orderType: 'Add-on', parentOrder: { id: order.id }, status: 'Confirmed', taxMode: 'INTRA',
      taxableTotal: '16438.35', cgstTotal: '1479.45', sgstTotal: '1479.45', grandTotal: '19397.25',
    });
    expect(r.body.lines[0]).toMatchObject({
      parentLineId: lineId, unitPrice: '12000.00', quantity: '5.000', serviceStart: '2026-12-16', serviceEnd: '2027-03-25', termEnd: '2027-03-25',
      billingTerm: 'Annual', prorata: { days: 100, amount: '16438.35' },
    });
    const pos = (await get(exec, `/sales-orders/${order.id}/licences`).expect(200)).body.lines[0];
    expect(pos).toMatchObject({ added: '5.000', current: '15.000' });
    expect(pos.addOns[0]).toMatchObject({ quantity: '5.000', amount: '16438.35', order: { id: r.body.id, status: 'Confirmed' } });
    // The same view from the add-on order shows the original licence.
    expect((await get(exec, `/sales-orders/${r.body.id}/licences`).expect(200)).body.order.id).toBe(order.id);
    // The original lines are locked now.
    expect((await patch(exec, `/sales-orders/${order.id}`, { lines: [] }).expect(409)).body.code).toBe('LINES_LOCKED');

    const inv = await post(admin, `/sales-orders/${r.body.id}/convert`, { to: 'INVOICE' }).expect(201);
    expect(inv.body).toMatchObject({ taxableTotal: '16438.35', grandTotal: '19397.25' });
    expect(inv.body.lines[0]).toMatchObject({ parentLineId: lineId, serviceStart: '2026-12-16', serviceEnd: '2027-03-25' });

    // A draft add-on counts as pending, not as licences.
    await post(exec, `/sales-orders/${order.id}/add-on`, { effectiveDate: '2027-01-10', items: [{ lineId, quantity: '2' }] }).expect(201);
    expect((await get(exec, `/sales-orders/${order.id}/licences`).expect(200)).body.lines[0]).toMatchObject({ current: '15.000', pending: '2.000' });
  });

  it('refuses add-on lines on quotes and for another account', async () => {
    const q = await post(admin, '/quotes', {
      subject: 'x', entityId, accountId, quoteDate: '2026-12-16',
      lines: [{ parentLineId: lineId, description: 'more', quantity: '1', unitPrice: '1', taxRate: '18' }],
    }).expect(400);
    expect(q.body.details[0].path).toBe('lines.0.parentLineId');
    const so = await post(admin, '/sales-orders', {
      subject: 'x', entityId, accountId, orderDate: '2026-12-16',
      lines: [{ parentLineId: lineId, description: 'more', quantity: '1', unitPrice: '1', taxRate: '18' }],
    }).expect(400);
    expect(so.body.details[0].message).toMatch(/another account/);
  });

  it('pro-rates monthly licences to the month end', async () => {
    const monthly = (await post(admin, '/products', {
      name: 'Backup seat', category: 'AMC', priceMonthly: '1000', billingFrequency: 'Monthly', hsnSac: '997331', taxRate: '18',
    }).expect(201)).body.id;
    const so = await post(admin, '/sales-orders', {
      subject: 'Backup', entityId, accountId, orderDate: '2026-12-01', status: 'Confirmed',
      lines: [{ productId: monthly, description: 'Backup seat', quantity: '4', unitPrice: '1000', taxRate: '18', serviceStart: '2026-12-01' }],
    }).expect(201);
    expect(so.body.lines[0]).toMatchObject({ serviceEnd: '2026-12-31', termEnd: '2027-11-30', taxable: '4000.00' });
    const addOn = await post(admin, `/sales-orders/${so.body.id}/add-on`, { effectiveDate: '2026-12-16', items: [{ lineId: so.body.lines[0].id, quantity: '2' }], confirm: true }).expect(201);
    expect(addOn.body.lines[0]).toMatchObject({ serviceEnd: '2026-12-31', termEnd: '2027-11-30', taxable: '1032.26', billingTerm: 'Monthly', prorata: { days: 16, periodDays: 31 } });
  });

  it('bills an annual product on a monthly term when the line asks for it', async () => {
    const so = await post(admin, '/sales-orders', {
      subject: 'M365 monthly', entityId, accountId, orderDate: '2027-01-10', status: 'Confirmed',
      lines: [{ productId: annual, description: 'M365 monthly', quantity: '3', unitPrice: '1100', taxRate: '18', billingTerm: 'Monthly', serviceStart: '2027-01-10' }],
    }).expect(201);
    expect(so.body.lines[0]).toMatchObject({ billingTerm: 'Monthly', serviceEnd: '2027-02-09', termEnd: '2028-01-09', taxable: '3300.00' });
    // 20 Jan to 9 Feb: 21 of the 31 days of that billing month.
    const addOn = await post(admin, `/sales-orders/${so.body.id}/add-on`, { effectiveDate: '2027-01-20', items: [{ lineId: so.body.lines[0].id, quantity: '1' }], confirm: true }).expect(201);
    expect(addOn.body.lines[0]).toMatchObject({ billingTerm: 'Monthly', serviceEnd: '2027-02-09', termEnd: '2028-01-09', taxable: '745.16' });
  });
});
