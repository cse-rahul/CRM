import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/** Conversion mapping: custom fields filled from the source record when a lead or a document converts. */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;
let seat: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const field = (module: string, apiName: string, type: string, extra: object = {}) =>
  post(admin, '/admin/custom-fields', { module, apiName, label: apiName, type, ...extra }).expect(201);

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await put(admin, `/admin/issuing-entities/${entityId}/users`, { userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
  seat = (await post(admin, '/products', { name: 'M365 seat', category: 'Software', priceMonthly: '1100', priceAnnual: '1000', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;

  await field('LEAD', 'region', 'PICKLIST', { options: { values: ['North', 'West', 'South'] } });
  await field('LEAD', 'budget', 'CURRENCY');
  await field('LEAD', 'referred_by', 'TEXT');
  await field('ACCOUNT', 'acc_region', 'PICKLIST', { options: { values: ['North', 'West'] } });
  await field('ACCOUNT', 'lead_rating', 'TEXT');
  await field('CONTACT', 'referral', 'TEXT');
  await field('DEAL', 'budget_at_lead', 'DECIMAL', { options: { scale: 0 } });
  await field('DEAL', 'calc', 'FORMULA', { options: { expression: 'amount * 2' } });
  await field('QUOTE', 'po_number', 'TEXT');
  await field('DEAL', 'competitor', 'TEXT');
  await field('QUOTE', 'competitor_q', 'TEXT');
  await field('QUOTE', 'expected_close', 'DATE');
  await field('QUOTE', 'deal_size', 'CURRENCY');
  await field('SALES_ORDER', 'customer_po', 'TEXT');
  await field('INVOICE', 'customer_po', 'TEXT');
});
afterAll(async () => { await w.close(); });

describe('conversion mapping', () => {
  it('lists every conversion with what the app copies itself, for those who manage settings', async () => {
    await get(exec, '/admin/conversion-mappings').expect(403);
    const all = (await get(admin, '/admin/conversion-mappings').expect(200)).body as { source: string; target: string; system: { from: string; to: string }[]; targetFields: { key: string }[] }[];
    expect(all.map((p) => `${p.source}>${p.target}`)).toEqual(['LEAD>ACCOUNT', 'LEAD>CONTACT', 'LEAD>DEAL', 'DEAL>QUOTE', 'QUOTE>SALES_ORDER', 'QUOTE>INVOICE', 'SALES_ORDER>INVOICE']);
    const deal = all.find((p) => p.target === 'DEAL')!;
    expect(deal.targetFields.map((f) => f.key)).toEqual(['budget_at_lead', 'competitor']); // formulas are never targets
    expect(all.find((p) => p.source === 'QUOTE' && p.target === 'INVOICE')!.system.map((s) => s.to)).toContain('Line items');
  });

  it('refuses standard targets, formulas, type mismatches and a target mapped twice', async () => {
    const save = (fields: object[]) => put(admin, '/admin/conversion-mappings/LEAD/DEAL', { fields });
    expect((await save([{ from: 'leadSource', to: 'amount' }]).expect(400)).body.message).toMatch(/not a custom field/);
    expect((await save([{ from: 'customFields.budget', to: 'calc' }]).expect(400)).body.message).toMatch(/calculated/);
    expect((await save([{ from: 'email', to: 'budget_at_lead' }]).expect(400)).body.message).toMatch(/types do not match/);
    expect((await save([{ from: 'customFields.budget', to: 'budget_at_lead' }, { from: 'annualRevenue', to: 'budget_at_lead' }]).expect(400)).body.message).toMatch(/twice/);
    await put(admin, '/admin/conversion-mappings/DEAL/LEAD', { fields: [] }).expect(404);
  });

  it('fills the custom fields of the account, contact and deal a lead becomes; a value that does not fit is left out', async () => {
    await put(admin, '/admin/conversion-mappings/LEAD/ACCOUNT', { fields: [{ from: 'customFields.region', to: 'acc_region' }, { from: 'rating', to: 'lead_rating' }] }).expect(200);
    await put(admin, '/admin/conversion-mappings/LEAD/CONTACT', { fields: [{ from: 'customFields.referred_by', to: 'referral' }] }).expect(200);
    const saved = (await put(admin, '/admin/conversion-mappings/LEAD/DEAL', { fields: [{ from: 'customFields.budget', to: 'budget_at_lead' }] }).expect(200)).body;
    expect(saved.mappings).toEqual([{ from: 'customFields.budget', to: 'budget_at_lead' }]);

    const lead = async (region: string) => (await post(admin, '/leads', {
      lastName: `Shah ${region}`, company: `Shah ${region} Exports`, rating: 'Hot',
      customFields: { region, budget: '250000.60', referred_by: 'Mehta' },
    }).expect(201)).body.id as string;

    const west = await lead('West');
    const conv = (await post(admin, `/leads/${west}/convert`, { deal: { name: 'Shah AMC', amount: '250000.00' } }).expect(200)).body;
    expect((await get(admin, `/accounts/${conv.accountId}`).expect(200)).body).toMatchObject({ name: 'Shah West Exports', customFields: { acc_region: 'West', lead_rating: 'Hot' } });
    expect((await get(admin, `/contacts/${conv.contactId}`).expect(200)).body.customFields).toMatchObject({ referral: 'Mehta' });
    // Rounded to the field's scale; the deal's own amount comes from the conversion dialog, not the mapping.
    expect((await get(admin, `/deals/${conv.dealId}`).expect(200)).body).toMatchObject({ amount: '250000.00', customFields: { budget_at_lead: '250001' } });

    // South is not a value of the account's picklist: left out, and the conversion still goes through.
    const south = await lead('South');
    const conv2 = (await post(admin, `/leads/${south}/convert`, {}).expect(200)).body;
    const acc = (await get(admin, `/accounts/${conv2.accountId}`).expect(200)).body;
    expect(acc.customFields.acc_region).toBeUndefined();
    expect(acc.customFields.lead_rating).toBe('Hot');
  });

  it('starts a quote from a deal with its name, account, contact and mapped fields, saving nothing', async () => {
    const contactId = (await post(admin, '/contacts', { lastName: 'Kulkarni', accountId }).expect(201)).body.id;
    const deal = (await post(admin, '/deals', {
      name: 'Pune Traders M365', accountId, contactId, amount: '480000.50', closingDate: '2027-01-15', customFields: { competitor: 'Zoho' },
    }).expect(201)).body;
    const empty = (await get(admin, `/deals/${deal.id}/quote-draft`).expect(200)).body;
    expect(empty).toMatchObject({ subject: 'Pune Traders M365', dealId: deal.id, accountId, contactId, customFields: {} });
    expect(empty.account).toMatchObject({ id: accountId, name: 'Pune Traders' });
    expect(empty.deal).toEqual({ id: deal.id, name: 'Pune Traders M365' });

    await put(admin, '/admin/conversion-mappings/DEAL/QUOTE', { fields: [
      { from: 'customFields.competitor', to: 'competitor_q' }, { from: 'closingDate', to: 'expected_close' }, { from: 'amount', to: 'deal_size' },
    ] }).expect(200);
    expect((await put(admin, '/admin/conversion-mappings/DEAL/QUOTE', { fields: [{ from: 'closingDate', to: 'deal_size' }] }).expect(400)).body.message).toMatch(/types do not match/);
    const draft = (await get(admin, `/deals/${deal.id}/quote-draft`).expect(200)).body;
    expect(draft.customFields).toEqual({ competitor_q: 'Zoho', expected_close: '2027-01-15', deal_size: '480000.50' });
    const all = (await get(admin, '/admin/conversion-mappings').expect(200)).body as { source: string; target: string; system: { from: string; to: string }[] }[];
    expect(all.find((m) => m.source === 'DEAL' && m.target === 'QUOTE')!.system.map((c) => `${c.from}>${c.to}`)).toContain('Deal name>Subject');

    // Nothing was saved: no quote on the deal yet.
    expect((await get(admin, `/quotes?filter=${encodeURIComponent(JSON.stringify([{ field: 'dealId', op: 'eq', value: deal.id }]))}`).expect(200)).body.items).toHaveLength(0);
    await get(admin, '/deals/00000000-0000-4000-8000-000000000000/quote-draft').expect(404);
  });

  it('carries a quote’s custom fields to the order and invoice, leaving lines, prices and service dates as the app sets them', async () => {
    await put(admin, '/admin/conversion-mappings/QUOTE/SALES_ORDER', { fields: [{ from: 'customFields.po_number', to: 'customer_po' }] }).expect(200);
    await put(admin, '/admin/conversion-mappings/SALES_ORDER/INVOICE', { fields: [{ from: 'customFields.customer_po', to: 'customer_po' }] }).expect(200);
    const quote = (await post(admin, '/quotes', {
      subject: 'M365', entityId, accountId, quoteDate: '2026-03-20', category: 'Software', subscriptionStart: '2026-04-01', subscriptionEnd: '2027-03-31',
      lines: [{ productId: seat, description: 'M365 seat', quantity: '10', unitPrice: '12000', taxRate: '18', billingTerm: 'Annual' }],
      customFields: { po_number: 'PO-77' },
    }).expect(201)).body;
    const so = (await post(admin, `/quotes/${quote.id}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    expect(so.customFields).toMatchObject({ customer_po: 'PO-77' });
    const pick = (l: Record<string, unknown>) => ({ quantity: l.quantity, unitPrice: l.unitPrice, billingTerm: l.billingTerm, serviceStart: l.serviceStart, serviceEnd: l.serviceEnd, termEnd: l.termEnd, taxable: l.taxable });
    expect(so.lines.map(pick)).toEqual(quote.lines.map(pick));
    expect(so.grandTotal).toBe(quote.grandTotal);
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect(inv.customFields).toMatchObject({ customer_po: 'PO-77' });
    expect(inv.grandTotal).toBe(so.grandTotal);
  });
});
