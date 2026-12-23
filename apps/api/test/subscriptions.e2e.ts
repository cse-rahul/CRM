import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

process.env.CRM_TODAY = '2026-12-18';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;
let seatProduct: string;
let backupProduct: string;
let wonStage: string;
let parentDeal: { id: string };
let sub: { id: string; seats: number };
let renewalInvoiceId: string;
let upsell: { deal: { id: string; kind: string; parentDeal: { id: string } }; quote: { id: string; lines: Record<string, unknown>[] } };


const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, version: number, body: object) => w.http().patch(api(path)).set(bearer(u)).set('If-Match', `"${version}"`).send(body);

/** Quote → sales order (confirmed) → invoice → issued. */
async function invoiceQuote(quoteId: string) {
  const so = (await post(admin, `/quotes/${quoteId}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
  const confirmed = (await patch(admin, `/sales-orders/${so.id}`, so.version, { status: 'Confirmed' }).expect(200)).body;
  const inv = (await post(admin, `/sales-orders/${confirmed.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
  return { so: confirmed, invoice: inv };
}
const issue = (invoiceId: string) => post(admin, `/invoices/${invoiceId}/issue`);
const subscriptions = async (dealId: string) => (await get(admin, `/deals/${dealId}/subscriptions`).expect(200)).body;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id, exec.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27', ownerId: exec.id }).expect(201)).body.id;
  seatProduct = (await post(admin, '/products', { name: 'M365 seat', category: 'Software', priceMonthly: '1100', priceAnnual: '1000', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
  backupProduct = (await post(admin, '/products', { name: 'Cloud backup', category: 'Software', priceMonthly: '550', priceAnnual: '500', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
  const pipelines = (await get(admin, '/pipelines').expect(200)).body;
  wonStage = pipelines[0].stages.find((s: { kind: string }) => s.kind === 'WON').id;

  // The original sale: 10 users, 1 Apr 2026 to 31 Mar 2027, invoiced.
  const deal = (await post(admin, '/deals', { name: 'Pune Traders M365', accountId, amount: '120000', ownerId: exec.id }).expect(201)).body;
  const quote = (await post(admin, '/quotes', {
    subject: 'M365', entityId, accountId, dealId: deal.id, quoteDate: '2026-03-20', category: 'Software', subscriptionStart: '2026-04-01', subscriptionEnd: '2027-03-31',
    lines: [{ productId: seatProduct, description: 'M365 seat', quantity: '10', unitPrice: '12000', taxRate: '18', billingTerm: 'Annual' }],
  }).expect(201)).body;
  const { invoice } = await invoiceQuote(quote.id);
  await issue(invoice.id).expect(200);
  parentDeal = (await patch(admin, `/deals/${deal.id}`, deal.version, { stageId: wonStage }).expect(200)).body;
});
afterAll(async () => { await w.close(); });

describe('subscriptions from invoices', () => {
  it('creates the subscription when the invoice for a new licence is issued', async () => {
    const r = await subscriptions(parentDeal.id);
    expect(r).toMatchObject({ won: true, kind: 'NEW', canUpsell: true });
    expect(r.subscriptions).toHaveLength(1);
    expect(r.subscriptions[0]).toMatchObject({
      name: 'M365 seat', billingCycle: 'ANNUAL', unitPrice: '12000.00', seats: 10, startDate: '2026-04-01', endDate: '2027-03-31', status: 'ACTIVE',
    });
    expect(r.subscriptions[0].changes).toMatchObject([{ type: 'NEW', seatsDelta: 10, seatsAfter: 10 }]);
    sub = r.subscriptions[0];
  });
});

describe('upsell: add users', () => {

  it('previews the worked example without writing anything', async () => {
    const before = (await get(admin, '/deals?count=true').expect(200)).body.total;
    const r = await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 5, effectiveDate: '2026-12-18' }).expect(200);
    expect(r.body).toMatchObject({
      seats: 5, billingCycle: 'ANNUAL', listPrice: '12000.00', perUserPrice: '3419.18', remainingDays: 104, cycleDays: 365,
      periodStart: '2026-04-01', periodEnd: '2027-03-31', endDate: '2027-03-31',
      subtotal: '17095.90', taxable: '17095.90', cgst: '1538.63', sgst: '1538.63', igst: '0.00', gst: '3077.26', total: '20173.16',
      description: 'Add-on 5 users, 18-Dec-2026 to 31-Mar-2027 (104/365 days)',
      subscription: { id: sub.id, seats: 10, newSeats: 15, endDate: '2027-03-31' },
    });
    expect((await get(admin, '/deals?count=true').expect(200)).body.total).toBe(before);
  });

  it('refuses dates outside the term, other deals, open deals and inactive subscriptions', async () => {
    const late = await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 5, effectiveDate: '2027-04-01' }).expect(400);
    expect(late.body.details[0].path).toBe('effectiveDate');
    const early = await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 5, effectiveDate: '2026-03-01' }).expect(400);
    expect(early.body.message).toMatch(/before the term starts/);
    expect((await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 0, effectiveDate: '2026-12-18' }).expect(400)).body.details[0].path).toBe('seats');
    const open = (await post(admin, '/deals', { name: 'Open deal', accountId, ownerId: exec.id }).expect(201)).body;
    expect((await post(exec, `/deals/${open.id}/upsell/preview`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2026-12-18' }).expect(422)).body.code).toBe('DEAL_NOT_WON');
    const other = (await patch(admin, `/deals/${open.id}`, open.version, { stageId: wonStage }).expect(200)).body;
    expect((await post(exec, `/deals/${other.id}/upsell/preview`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2026-12-18' }).expect(400)).body.message).toMatch(/does not belong/);

    // A cancelled subscription cannot take users.
    await w.as(admin, 'Administrator', 'ceo', () => w.db.tx((tx) => tx.subscription.update({ where: { id: sub.id }, data: { status: 'CANCELLED' } })));
    expect((await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2026-12-18' }).expect(422)).body.code).toBe('SUBSCRIPTION_NOT_ACTIVE');
    await w.as(admin, 'Administrator', 'ceo', () => w.db.tx((tx) => tx.subscription.update({ where: { id: sub.id }, data: { status: 'ACTIVE' } })));
  });

  it('creates an UPSELL deal and quote v1 with a frozen snapshot, leaving the parent deal alone', async () => {
    const r = await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 5, effectiveDate: '2026-12-18', requestKey: 'upsell-key-0001' }).expect(201);
    upsell = r.body;
    expect(r.body.replayed).toBe(false);
    expect(r.body.deal).toMatchObject({ kind: 'UPSELL', dealType: 'Upsell', amount: '17095.90', parentDeal: { id: parentDeal.id }, account: { id: accountId } });
    expect(r.body.quote).toMatchObject({ category: 'Software', subscriptionStart: '2026-12-18', subscriptionEnd: '2027-03-31', taxableTotal: '17095.90', grandTotal: '20173.16' });
    expect(r.body.quote.lines[0]).toMatchObject({
      description: 'Add-on 5 users, 18-Dec-2026 to 31-Mar-2027 (104/365 days)', quantity: '5.000', unitPrice: '3419.18',
      subscriptionId: sub.id, subscriptionAction: 'ADD_SEATS', serviceStart: '2026-12-18', termEnd: '2027-03-31',
      snapshot: { kind: 'ADD_SEATS', listPrice: '12000.00', unitPrice: '3419.18', remainingDays: 104, cycleDays: 365, endDate: '2027-03-31', billingCycle: 'ANNUAL', seatsBefore: 10 },
    });
    expect(r.body.version).toMatchObject({ revision: 1 });
    expect((await get(admin, `/deals/${parentDeal.id}`).expect(200)).body.amount).toBe('120000.00');

    // Quote v1 has a PDF and a timeline entry; the parent deal's timeline shows the upsell.
    const versions = (await get(exec, `/quotes/${upsell.quote.id}/versions`).expect(200)).body;
    expect(versions).toMatchObject([{ revision: 1, grandTotal: '20173.16', lineCount: 1 }]);
    const pdf = await get(exec, `/quotes/${upsell.quote.id}/versions/1/pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const quoteTimeline = (await get(exec, `/quotes/${upsell.quote.id}/timeline`).expect(200)).body.items;
    expect(quoteTimeline.map((i: { action: string }) => i.action)).toContain('QUOTE_VERSION');
    const parentTimeline = (await get(exec, `/deals/${parentDeal.id}/timeline`).expect(200)).body.items;
    expect(parentTimeline.find((i: { action: string }) => i.action === 'UPSELL_CREATED')).toMatchObject({ metadata: { dealId: upsell.deal.id, seats: 5 } });
  });

  it('returns the same deal for a repeated or concurrent submit with the same key', async () => {
    const again = await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 5, effectiveDate: '2026-12-18', requestKey: 'upsell-key-0001' }).expect(201);
    expect(again.body).toMatchObject({ replayed: true, deal: { id: upsell.deal.id }, quote: { id: upsell.quote.id } });
    const both = await Promise.all([1, 2].map(() => post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 2, effectiveDate: '2026-12-20', requestKey: 'upsell-key-0002' })));
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0]!.body.deal.id).toBe(both[1]!.body.deal.id);
    const children = (await get(admin, `/deals?filter=${encodeURIComponent(JSON.stringify([{ field: 'parentDealId', op: 'eq', value: parentDeal.id }]))}`).expect(200)).body.items;
    expect(children.filter((d: { name: string }) => d.name.startsWith('Add 2 users'))).toHaveLength(1);
  });

  it('adds the users only when the invoice is issued, once', async () => {
    const { invoice } = await invoiceQuote(upsell.quote.id);
    expect(invoice.lines[0]).toMatchObject({ subscriptionId: sub.id, subscriptionAction: 'ADD_SEATS', unitPrice: '3419.18', snapshot: { remainingDays: 104 } });
    expect((await subscriptions(parentDeal.id)).subscriptions[0].seats).toBe(10);
    await issue(invoice.id).expect(200);
    const s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s.seats).toBe(15);
    expect(s.changes[0]).toMatchObject({ type: 'ADD_SEATS', seatsDelta: 5, seatsAfter: 15, effectiveDate: '2026-12-18', prorationDays: 104, cycleDays: 365, amount: '17095.90', invoiceId: invoice.id });
    expect(s.changes[0].appliedAt).toBeTruthy();
    expect((await issue(invoice.id).expect(409)).body.code).toBe('ALREADY_ISSUED');
    expect((await subscriptions(parentDeal.id)).subscriptions[0].seats).toBe(15);
    // The upsell deal shows the same subscription.
    expect((await subscriptions(upsell.deal.id)).subscriptions[0]).toMatchObject({ id: sub.id, seats: 15 });
  });

  it('keeps every user when two add-on invoices are issued at the same time', async () => {
    const a = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 3, effectiveDate: '2027-01-05' }).expect(201)).body;
    const b = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 4, effectiveDate: '2027-01-06' }).expect(201)).body;
    const [ia, ib] = await Promise.all([invoiceQuote(a.quote.id), invoiceQuote(b.quote.id)]);
    const results = await Promise.all([issue(ia.invoice.id), issue(ib.invoice.id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s.seats).toBe(15 + 3 + 4);
    expect(s.changes.filter((c: { type: string }) => c.type === 'ADD_SEATS').map((c: { seatsDelta: number }) => c.seatsDelta).sort()).toEqual([3, 4, 5]);
  });

  it('waits for payment when the organisation applies licences on payment', async () => {
    await w.http().patch(api('/admin/subscription-settings')).set(bearer(exec)).send({ seatApplyOn: 'PAYMENT_CONFIRMED' }).expect(403);
    expect((await w.http().patch(api('/admin/subscription-settings')).set(bearer(admin)).send({ seatApplyOn: 'PAYMENT_CONFIRMED' }).expect(200)).body)
      .toEqual({ seatApplyOn: 'PAYMENT_CONFIRMED' });
    const up = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2027-02-01' }).expect(201)).body;
    const { invoice } = await invoiceQuote(up.quote.id);
    await issue(invoice.id).expect(200);
    let s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s).toMatchObject({ seats: 22, pendingSeats: 1 });
    const paid = await post(admin, `/invoices/${invoice.id}/confirm-payment`).expect(200);
    expect(paid.body).toMatchObject({ status: 'Paid', amountPaid: paid.body.grandTotal });
    s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s).toMatchObject({ seats: 23, pendingSeats: 0 });
    expect((await post(admin, `/invoices/${invoice.id}/confirm-payment`).expect(409)).body.code).toBe('NOT_ISSUED');
    await w.http().patch(api('/admin/subscription-settings')).set(bearer(admin)).send({ seatApplyOn: 'INVOICE_ISSUED' }).expect(200);
  });
});

describe('cross-sell and renewal', () => {
  it('sells another product aligned to the parent end date as a new subscription', async () => {
    const pv = await post(exec, `/deals/${parentDeal.id}/cross-sell/preview`, {
      productId: backupProduct, seats: 4, effectiveDate: '2026-12-18', alignToSubscriptionId: sub.id,
    }).expect(200);
    // ₹6,000 × 104/365 = ₹1,709.59 a user.
    expect(pv.body).toMatchObject({ perUserPrice: '1709.59', remainingDays: 104, cycleDays: 365, endDate: '2027-03-31', taxable: '6838.36' });
    expect((await post(exec, `/deals/${parentDeal.id}/cross-sell/preview`, { productId: seatProduct, seats: 1, effectiveDate: '2026-12-18', alignToSubscriptionId: sub.id }).expect(400)).body.message)
      .toMatch(/same product/);

    const r = await post(exec, `/deals/${parentDeal.id}/cross-sell`, {
      productId: backupProduct, seats: 4, effectiveDate: '2026-12-18', alignToSubscriptionId: sub.id, requestKey: 'cross-sell-0001',
    }).expect(201);
    expect(r.body.deal).toMatchObject({ kind: 'CROSS_SELL', parentDeal: { id: parentDeal.id }, account: { id: accountId } });
    expect(r.body.quote.lines[0]).toMatchObject({ unitPrice: '1709.59', termEnd: '2027-03-31', snapshot: { kind: 'CO_TERM', listPrice: '6000.00' } });
    const { invoice } = await invoiceQuote(r.body.quote.id);
    await issue(invoice.id).expect(200);
    const subs = (await subscriptions(r.body.deal.id)).subscriptions;
    expect(subs).toMatchObject([{ name: 'Cloud backup', seats: 4, unitPrice: '6000.00', startDate: '2026-12-18', endDate: '2027-03-31', status: 'ACTIVE' }]);
  });

  it('sells another product on its own term when not aligned', async () => {
    const r = await post(exec, `/deals/${parentDeal.id}/cross-sell`, { productId: backupProduct, seats: 2, billingTerm: 'Monthly', effectiveDate: '2027-01-01' }).expect(201);
    expect(r.body.quote.lines[0]).toMatchObject({ unitPrice: '550.00', billingTerm: 'Monthly', serviceStart: '2027-01-01', termEnd: '2027-12-31' });
  });

  it('sells new users at the contracted rate even after the price book changes', async () => {
    const product = (await get(admin, `/products/${seatProduct}`).expect(200)).body;
    await patch(admin, `/products/${seatProduct}`, product.version, { priceAnnual: '1100' }).expect(200);
    const pv = (await post(exec, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2027-01-10' }).expect(200)).body;
    // The contract is ₹12,000 a user a year (the price book now says ₹13,200); 81 of 365 days left.
    expect(pv).toMatchObject({ listPrice: '12000.00', perUserPrice: '2663.01', remainingDays: 81, cycleDays: 365, billingCycle: 'ANNUAL', priceSource: 'CONTRACT' });
    const deal = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2027-01-10' }).expect(201)).body;
    expect(deal.quote.lines[0]).toMatchObject({ unitPrice: '2663.01', billingTerm: 'Annual', snapshot: { listPrice: '12000.00', priceSource: 'CONTRACT' } });
    expect((await subscriptions(parentDeal.id)).subscriptions[0]).toMatchObject({ unitPrice: '12000.00' });
    expect((await get(exec, `/quotes/${upsell.quote.id}`).expect(200)).body.lines[0]).toMatchObject({ unitPrice: '3419.18', snapshot: { listPrice: '12000.00' } });
  });

  it('renews every current user at the latest price for another term', async () => {
    const r = await post(admin, `/subscriptions/${sub.id}/renewal`, { requestKey: 'renewal-0001' }).expect(201);
    // The admin clicks Renew, but the deal and quote stay with the original deal's owner.
    expect(r.body.deal).toMatchObject({ kind: 'RENEWAL', parentDeal: { id: parentDeal.id }, owner: { id: exec.id } });
    expect(r.body.quote.owner).toMatchObject({ id: exec.id });
    expect(r.body.quote.lines[0]).toMatchObject({
      quantity: '23.000', unitPrice: '13200.00', serviceStart: '2027-04-01', termEnd: '2028-03-31', subscriptionAction: 'RENEWAL',
      description: 'Renewal 23 users, 01-Apr-2027 to 31-Mar-2028',
    });
    expect(r.body.quote.taxableTotal).toBe('303600.00');
    const { invoice } = await invoiceQuote(r.body.quote.id);
    renewalInvoiceId = invoice.id;
    await issue(invoice.id).expect(200);
    const s = (await subscriptions(parentDeal.id)).subscriptions[0];
    // From the new term every user is on the renewed price.
    expect(s).toMatchObject({ seats: 23, endDate: '2028-03-31', unitPrice: '13200.00' });
    expect(s.changes[0]).toMatchObject({ type: 'RENEWAL', seatsDelta: 0, seatsAfter: 23, endDateAfter: '2028-03-31' });
  });

  it('takes licences back when their invoice is cancelled, and counts the order line again on a new invoice', async () => {
    const up = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 2, effectiveDate: '2027-05-01' }).expect(201)).body;
    const { so, invoice } = await invoiceQuote(up.quote.id);
    await issue(invoice.id).expect(200);
    expect((await subscriptions(parentDeal.id)).subscriptions[0].seats).toBe(25);

    const cancelled = await post(admin, `/invoices/${invoice.id}/cancel`, { reason: 'Customer withdrew' }).expect(200);
    expect(cancelled.body).toMatchObject({ status: 'Cancelled' });
    expect(cancelled.body.notes).toMatch(/Cancelled: Customer withdrew/);
    let s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s.seats).toBe(23);
    expect(s.changes[0]).toMatchObject({ type: 'REVERSAL', seatsDelta: -2, seatsAfter: 23, invoiceId: invoice.id });
    expect((await post(admin, `/invoices/${invoice.id}/cancel`, {}).expect(409)).body.code).toBe('ALREADY_CANCELLED');
    const timeline = (await get(admin, `/invoices/${invoice.id}/timeline`).expect(200)).body.items;
    expect(timeline[0]).toMatchObject({ action: 'INVOICE_CANCELLED', metadata: { from: 'Issued', reason: 'Customer withdrew' } });

    // The same order invoiced again adds the users again.
    const again = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    await issue(again.id).expect(200);
    s = (await subscriptions(parentDeal.id)).subscriptions[0];
    expect(s.seats).toBe(25);
  });

  it('voids licences still waiting for payment, and refuses to cancel a renewal that took effect', async () => {
    await w.http().patch(api('/admin/subscription-settings')).set(bearer(admin)).send({ seatApplyOn: 'PAYMENT_CONFIRMED' }).expect(200);
    const up = (await post(exec, `/deals/${parentDeal.id}/upsell`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2027-05-02' }).expect(201)).body;
    const { invoice } = await invoiceQuote(up.quote.id);
    await issue(invoice.id).expect(200);
    expect((await subscriptions(parentDeal.id)).subscriptions[0]).toMatchObject({ seats: 25, pendingSeats: 1 });
    await post(admin, `/invoices/${invoice.id}/cancel`, {}).expect(200);
    expect((await subscriptions(parentDeal.id)).subscriptions[0]).toMatchObject({ seats: 25, pendingSeats: 0 });
    expect((await post(admin, `/invoices/${invoice.id}/confirm-payment`).expect(409)).body.code).toBe('NOT_ISSUED');
    await w.http().patch(api('/admin/subscription-settings')).set(bearer(admin)).send({ seatApplyOn: 'INVOICE_ISSUED' }).expect(200);

    expect((await post(admin, `/invoices/${renewalInvoiceId}/cancel`, {}).expect(409)).body.code).toBe('RENEWAL_APPLIED');
  });

  it('marks a paid invoice unpaid without touching its licences', async () => {
    await post(admin, `/invoices/${renewalInvoiceId}/confirm-payment`).expect(200);
    const r = await post(admin, `/invoices/${renewalInvoiceId}/mark-unpaid`).expect(200);
    expect(r.body).toMatchObject({ status: 'Issued', amountPaid: '0.00' });
    expect((await post(admin, `/invoices/${renewalInvoiceId}/mark-unpaid`).expect(409)).body.code).toBe('NOT_PAID');
    expect((await subscriptions(parentDeal.id)).subscriptions[0].seats).toBe(25);
  });

  it('hides subscriptions of deals the caller cannot see', async () => {
    const other = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Other Exec' });
    await get(other, `/deals/${parentDeal.id}/subscriptions`).expect(404);
    await post(other, `/deals/${parentDeal.id}/upsell/preview`, { subscriptionId: sub.id, seats: 1, effectiveDate: '2026-12-18' }).expect(404);
  });
});
