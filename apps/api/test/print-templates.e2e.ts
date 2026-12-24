import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;
let quoteId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
/** A PDF response as bytes. */
const pdf = (u: TestUser, path: string) => get(u, path).buffer(true).parse((res, cb) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
});

let standard: Record<string, unknown>;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo', profile: 'Sales Executive', name: 'Ravi Rep' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Contoso India', billingStateCode: '27' }).expect(201)).body.id;
  const contactId = (await post(admin, '/contacts', { firstName: 'Meera', lastName: 'Iyer', accountId, email: 'meera@contoso.in' }).expect(201)).body.id;
  quoteId = (await post(admin, '/quotes', {
    subject: 'Laptops', entityId, accountId, contactId, quoteDate: '2027-01-05',
    lines: [{ description: 'Laptop', quantity: '2', unitPrice: '50000.00', taxRate: '18', hsnSac: '8471' }],
  }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

describe('print templates', () => {
  it('starts with the standard layout and lists merge fields', async () => {
    const list = (await get(exec, '/print-templates?module=quote').expect(200)).body;
    expect(list.items).toEqual([]);
    expect(list.standard.title).toBe('QUOTATION');
    standard = list.standard;
    const groups = (await get(admin, '/print-templates/merge-fields?module=QUOTE').expect(200)).body as { group: string; fields: { key: string }[] }[];
    const keys = groups.flatMap((g) => g.fields.map((f) => f.key));
    expect(keys).toEqual(expect.arrayContaining(['Document.number', 'Document.grandTotal', 'Account.name', 'Contact.email', 'Company.gstin', 'Totals.amountInWords']));
    await get(exec, '/print-templates/merge-fields?module=QUOTE').expect(403);
  });

  it('saves several templates with one default, and refuses a broken design', async () => {
    const a = (await post(admin, '/admin/print-templates', {
      module: 'QUOTE', name: 'Price offer', isDefault: true,
      config: { ...standard, title: 'PRICE OFFER', accentColor: '#1d4ed8', introText: 'Dear {{Contact.firstName}}, here is our offer.' },
    }).expect(201)).body;
    expect(a).toMatchObject({ name: 'Price offer', isDefault: true, config: { title: 'PRICE OFFER' } });
    const b = (await post(admin, '/admin/print-templates', { module: 'QUOTE', name: 'Compact', isDefault: true, config: { ...standard, font: 'Times-Roman' } }).expect(201)).body;
    const list = (await get(admin, '/print-templates?module=QUOTE').expect(200)).body.items;
    expect(list.map((t: { name: string; isDefault: boolean }) => [t.name, t.isDefault])).toEqual([['Compact', true], ['Price offer', false]]);

    await post(admin, '/admin/print-templates', { module: 'QUOTE', name: 'Compact', config: standard }).expect(409);
    const bad = await post(admin, '/admin/print-templates', { module: 'QUOTE', name: 'No text', config: { ...standard, columns: [{ key: 'quantity', label: 'Qty' }] } }).expect(400);
    expect(bad.body.details[0].path).toContain('columns');
    await post(exec, '/admin/print-templates', { module: 'QUOTE', name: 'x', config: standard }).expect(403);

    await patch(admin, `/admin/print-templates/${a.id}`, { isDefault: true }).expect(200);
    expect((await get(admin, `/admin/print-templates/${b.id}`).expect(200)).body.isDefault).toBe(false);
  });

  it('previews a design as a PDF on the latest record', async () => {
    const res = await w.http().post(api('/admin/print-templates/preview')).set(bearer(admin))
      .send({ module: 'QUOTE', config: { ...standard, title: 'DRAFT LOOK' } }).buffer(true)
      .parse((r, cb) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('prints a quote with the template picked, saving a new version only when the template changes', async () => {
    const list = (await get(admin, '/print-templates?module=QUOTE').expect(200)).body.items as { id: string; name: string }[];
    const compact = list.find((t) => t.name === 'Compact')!.id;
    const first = await pdf(admin, `/quotes/${quoteId}/pdf`).expect(200);
    expect((first.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    await pdf(admin, `/quotes/${quoteId}/pdf`).expect(200);
    expect((await get(admin, `/quotes/${quoteId}/versions`).expect(200)).body).toHaveLength(1);
    await pdf(admin, `/quotes/${quoteId}/pdf?templateId=${compact}`).expect(200);
    expect((await get(admin, `/quotes/${quoteId}/versions`).expect(200)).body).toHaveLength(2);
    await get(admin, `/quotes/${quoteId}/pdf?templateId=72f988bf-86f1-41af-91ab-2d7cd011db47`).expect(400);
  });

  it('prints sales orders and proforma invoices', async () => {
    const so = (await post(admin, `/quotes/${quoteId}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    const soT = (await post(admin, '/admin/print-templates', {
      module: 'SALES_ORDER', name: 'Order', config: { ...(await get(admin, '/print-templates?module=SALES_ORDER').expect(200)).body.standard, title: 'ORDER CONFIRMATION' },
    }).expect(201)).body.id;
    expect(((await pdf(admin, `/sales-orders/${so.id}/pdf?templateId=${soT}`).expect(200)).body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    // A quote's template is not a sales order's.
    const quoteT = (await get(admin, '/print-templates?module=QUOTE').expect(200)).body.items[0].id;
    await get(admin, `/sales-orders/${so.id}/pdf?templateId=${quoteT}`).expect(400);

    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    await post(admin, `/invoices/${inv.id}/issue`, {}).expect(200);
    expect(((await pdf(admin, `/invoices/${inv.id}/pdf`).expect(200)).body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('deletes a template', async () => {
    const t = (await get(admin, '/print-templates?module=SALES_ORDER').expect(200)).body.items[0].id;
    await w.http().delete(api(`/admin/print-templates/${t}`)).set(bearer(admin)).expect(204);
    await get(admin, `/admin/print-templates/${t}`).expect(404);
  });
});
