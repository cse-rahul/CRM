import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let partner: string;
let endCo: string;
let m365: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patchRaw = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
const GUID = '72f988bf-86f1-41af-91ab-2d7cd011db47';

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  partner = (await post(admin, '/accounts', { name: 'Reseller Partner', billingStateCode: '27' }).expect(201)).body.id;
  endCo = (await post(admin, '/accounts', { name: 'Contoso India', billingStateCode: '27' }).expect(201)).body.id;
  m365 = (await post(admin, '/products', { name: 'M365 Business Standard', category: 'Software', priceAnnual: '1000', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

describe('end customer and Microsoft tenant', () => {
  let tenantId: string;

  it('keeps one record per Microsoft tenant, by tenant id and by domain', async () => {
    const t = (await post(admin, `/accounts/${endCo}/cloud-tenants`, {
      primaryDomain: 'https://www.Contoso.onmicrosoft.com/', directoryId: GUID.toUpperCase(), customDomains: ['contoso.in', 'CONTOSO.onmicrosoft.com'], name: 'Contoso prod',
    }).expect(201)).body;
    tenantId = t.id;
    expect(t).toMatchObject({ provider: 'Microsoft', primaryDomain: 'contoso.onmicrosoft.com', directoryId: GUID, customDomains: ['contoso.in'] });
    const dupe = await post(admin, `/accounts/${partner}/cloud-tenants`, { primaryDomain: 'contoso.onmicrosoft.com' }).expect(409);
    expect(dupe.body.message).toContain('Contoso India');
    expect((await post(admin, `/accounts/${partner}/cloud-tenants`, { primaryDomain: 'other.onmicrosoft.com', directoryId: GUID }).expect(409)).body.message).toContain('tenant id');
    expect((await post(admin, `/accounts/${partner}/cloud-tenants`, { primaryDomain: 'x.onmicrosoft.com', directoryId: 'not-a-guid' }).expect(400)).body.details[0].path).toBe('directoryId');
    expect((await post(admin, `/accounts/${partner}/cloud-tenants`, { primaryDomain: 'no spaces' }).expect(400)).body.details[0].path).toBe('primaryDomain');
    const list = (await get(admin, `/cloud-tenants?accountId=${endCo}&accountId=${partner}`).expect(200)).body;
    expect(list.map((x: { primaryDomain: string }) => x.primaryDomain)).toEqual(['contoso.onmicrosoft.com']);
  });

  it('checks that the tenant is the end customer\'s, and carries both from the deal to the invoice and subscription', async () => {
    const stage = (await get(admin, '/pipelines').expect(200)).body[0].stages.find((s: { kind: string }) => s.kind === 'WON').id;
    expect((await post(admin, '/deals', { name: 'x', accountId: partner, cloudTenantId: tenantId }).expect(400)).body.details[0].path).toBe('cloudTenantId');
    expect((await post(admin, '/deals', { name: 'x', accountId: partner, endCustomerId: partner }).expect(400)).body.details[0].path).toBe('endCustomerId');
    const deal = (await post(admin, '/deals', { name: 'Contoso M365', accountId: partner, endCustomerId: endCo, cloudTenantId: tenantId, stageId: stage }).expect(201)).body;
    expect(deal).toMatchObject({ endCustomer: { name: 'Contoso India' }, cloudTenant: { primaryDomain: 'contoso.onmicrosoft.com' } });

    const draft = (await get(admin, `/deals/${deal.id}/quote-draft`).expect(200)).body;
    expect(draft).toMatchObject({ accountId: partner, endCustomerId: endCo, cloudTenantId: tenantId, endCustomer: { name: 'Contoso India' } });
    const quote = (await post(admin, '/quotes', {
      subject: 'M365', entityId, accountId: partner, endCustomerId: endCo, cloudTenantId: tenantId, dealId: deal.id, quoteDate: '2026-12-20',
      lines: [{ productId: m365, description: 'M365', quantity: '10', unitPrice: '12000.00', taxRate: '18', billingTerm: 'Annual', serviceStart: '2026-12-20' }],
    }).expect(201)).body;
    const so = (await post(admin, `/quotes/${quote.id}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    expect(so).toMatchObject({ endCustomerId: endCo, cloudTenantId: tenantId });
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect(inv).toMatchObject({ endCustomer: { name: 'Contoso India' }, cloudTenant: { primaryDomain: 'contoso.onmicrosoft.com' } });
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);

    // The tenant is a party detail, not tax: it can still be corrected on the issued invoice.
    const issued = (await get(admin, `/invoices/${inv.id}`).expect(200)).body;
    await w.http().patch(api(`/invoices/${inv.id}`)).set(bearer(admin)).set('If-Match', `"${issued.version}"`).send({ cloudTenantId: null }).expect(200);

    const subs = (await get(admin, `/deals/${deal.id}/subscriptions`).expect(200)).body.subscriptions;
    expect(subs[0]).toMatchObject({ cloudTenant: { primaryDomain: 'contoso.onmicrosoft.com', directoryId: GUID }, oemSubscriptionId: null });
    const set = (await patchRaw(admin, `/subscriptions/${subs[0].id}/oem`, { oemSubscriptionId: ' 3f2c9a8e-1b4d-4c5e-9f6a-7b8c9d0e1f2a ', version: subs[0].version }).expect(200)).body;
    expect(set.oemSubscriptionId).toBe('3f2c9a8e-1b4d-4c5e-9f6a-7b8c9d0e1f2a');
    await patchRaw(admin, `/subscriptions/${subs[0].id}/oem`, { oemSubscriptionId: 'x', version: subs[0].version }).expect(409);
    expect((await patchRaw(admin, `/subscriptions/${subs[0].id}/oem`, { oemSubscriptionId: 'bad id!', version: set.version }).expect(400)).body.details[0].path).toBe('oemSubscriptionId');

    expect((await w.http().delete(api(`/cloud-tenants/${tenantId}`)).set(bearer(admin)).expect(409)).body.code).toBe('TENANT_IN_USE');
    expect((await patchRaw(admin, `/cloud-tenants/${tenantId}`, { isActive: false }).expect(200)).body.isActive).toBe(false);
    // An inactive tenant cannot be picked any more.
    await post(admin, '/deals', { name: 'y', accountId: endCo, cloudTenantId: tenantId }).expect(400);
  });
});

describe('bill to and ship to the end customer', () => {
  it("fills the end customer's address when billing or shipping to them, and carries the choice along", async () => {
    const reseller = (await post(admin, '/accounts', {
      name: 'Pune Reseller', billingStateCode: '27', billingAddress: { line1: '1 FC Road', city: 'Pune', stateCode: '27', pincode: '411004' },
    }).expect(201)).body.id;
    const blr = (await post(admin, '/accounts', {
      name: 'Bengaluru End Co', billingStateCode: '29',
      billingAddress: { line1: '5 MG Road', city: 'Bengaluru', stateCode: '29', pincode: '560001' },
      shippingAddress: { line1: 'Plot 9 Whitefield', city: 'Bengaluru', stateCode: '29', pincode: '560066' },
    }).expect(201)).body.id;
    const base = {
      subject: 'Laptops', entityId, accountId: reseller, quoteDate: '2026-12-20',
      lines: [{ description: 'Laptop', quantity: '1', unitPrice: '50000.00', taxRate: '18' }],
    };
    expect((await post(admin, '/quotes', { ...base, shipTo: 'End customer' }).expect(400)).body.details[0].path).toBe('shipTo');

    const q = (await post(admin, '/quotes', { ...base, endCustomerId: blr, shipTo: 'End customer' }).expect(201)).body;
    expect(q).toMatchObject({ billTo: 'Account', shipTo: 'End customer', billingStateCode: '27', shippingStateCode: '29' });
    expect(q.billingAddress).toMatchObject({ city: 'Pune' });
    expect(q.shippingAddress).toMatchObject({ line1: 'Plot 9 Whitefield' });

    const billed = (await patchRaw(admin, `/quotes/${q.id}`, { billTo: 'End customer' }).set('If-Match', `"${q.version}"`).expect(200)).body;
    expect(billed).toMatchObject({ billTo: 'End customer', billingStateCode: '29' });
    expect(billed.billingAddress).toMatchObject({ line1: '5 MG Road' });

    const so = (await post(admin, `/quotes/${q.id}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    expect(so).toMatchObject({ billTo: 'End customer', shipTo: 'End customer' });
    expect(so.shippingAddress).toMatchObject({ line1: 'Plot 9 Whitefield' });
  });
});

describe('licence publisher', () => {
  let tenant: string;
  beforeAll(async () => {
    tenant = (await post(admin, `/accounts/${endCo}/cloud-tenants`, { primaryDomain: 'fabrikam.onmicrosoft.com' }).expect(201)).body.id;
  });

  it('keeps a publisher on software products only', async () => {
    const p = (await post(admin, '/products', { name: 'Acrobat Pro', category: 'Software', licencePublisher: 'Adobe', priceAnnual: '900' }).expect(201)).body;
    expect(p.licencePublisher).toBe('Adobe');
    const hw = (await post(admin, '/products', { name: 'Laptop', category: 'Hardware', licencePublisher: 'Microsoft', unitPrice: '50000' }).expect(201)).body;
    expect(hw.licencePublisher).toBeNull();
  });

  it('asks for a Microsoft tenant only on Microsoft licences, and carries category and publisher from the deal', async () => {
    const deal = (await post(admin, '/deals', { name: 'Fabrikam M365', accountId: endCo, category: 'Software', licencePublisher: 'Microsoft', cloudTenantId: tenant }).expect(201)).body;
    expect(deal).toMatchObject({ category: 'Software', licencePublisher: 'Microsoft', cloudTenantId: tenant });
    expect((await get(admin, `/deals/${deal.id}/quote-draft`).expect(200)).body).toMatchObject({ category: 'Software', licencePublisher: 'Microsoft', cloudTenantId: tenant });

    // Another publisher, or no longer software: the tenant (and then the publisher) goes.
    const adobe = (await post(admin, '/deals', { name: 'Adobe', accountId: endCo, category: 'Software', licencePublisher: 'Adobe', cloudTenantId: tenant }).expect(201)).body;
    expect(adobe.cloudTenantId).toBeNull();
    const hw = (await w.http().patch(api(`/deals/${deal.id}`)).set(bearer(admin)).set('If-Match', `"${deal.version}"`).send({ category: 'Hardware' }).expect(200)).body;
    expect(hw).toMatchObject({ category: 'Hardware', licencePublisher: null, cloudTenantId: null });

    // A tenant without a publisher still means Microsoft software (as before publishers).
    const legacy = (await post(admin, '/quotes', { subject: 'Old style', entityId, accountId: endCo, cloudTenantId: tenant, quoteDate: '2026-12-20' }).expect(201)).body;
    expect(legacy).toMatchObject({ category: 'Software', licencePublisher: 'Microsoft', cloudTenantId: tenant });
  });

  it('names a non-Microsoft subscription id a licence key, without a tenant', async () => {
    const stage = (await get(admin, '/pipelines').expect(200)).body[0].stages.find((s: { kind: string }) => s.kind === 'WON').id;
    const acrobat = (await post(admin, '/products', { name: 'Acrobat Std', category: 'Software', licencePublisher: 'Adobe', priceAnnual: '600', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
    const deal = (await post(admin, '/deals', { name: 'Acrobat', accountId: endCo, category: 'Software', licencePublisher: 'Adobe', stageId: stage }).expect(201)).body;
    const quote = (await post(admin, '/quotes', {
      subject: 'Acrobat', entityId, accountId: endCo, dealId: deal.id, category: 'Software', licencePublisher: 'Adobe', quoteDate: '2026-12-20',
      lines: [{ productId: acrobat, description: 'Acrobat', quantity: '5', unitPrice: '7200.00', taxRate: '18', billingTerm: 'Annual', serviceStart: '2026-12-20' }],
    }).expect(201)).body;
    const inv = (await post(admin, `/quotes/${quote.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect(inv.licencePublisher).toBe('Adobe');
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);
    const sub = (await get(admin, `/deals/${deal.id}/subscriptions`).expect(200)).body.subscriptions[0];
    expect(sub).toMatchObject({ microsoft: false, product: { licencePublisher: 'Adobe' } });
    expect((await patchRaw(admin, `/subscriptions/${sub.id}/oem`, { cloudTenantId: tenant, version: sub.version }).expect(400)).body.details[0].path).toBe('cloudTenantId');
    const set = (await patchRaw(admin, `/subscriptions/${sub.id}/oem`, { oemSubscriptionId: 'VLA 1234-5678/AB.9', version: sub.version }).expect(200)).body;
    expect(set.oemSubscriptionId).toBe('VLA 1234-5678/AB.9');
  });
});
