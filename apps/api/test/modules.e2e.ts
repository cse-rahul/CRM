import { gstinCheckDigit } from '@crm/gst';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;

const KA_GSTIN = (() => { const s = '29AAACR5055K1Z'; return s + gstinCheckDigit(s); })();
const MH_CUSTOMER = (() => { const s = '27AAACR5055K1Z'; return s + gstinCheckDigit(s); })();

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  const e = await w.http().post('/api/v1/admin/issuing-entities').set(bearer(admin)).send({
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201);
  entityId = e.body.id;
  await w.http().put(`/api/v1/admin/issuing-entities/${entityId}/users`).set(bearer(admin)).send({ userIds: [admin.id] }).expect(200);
});
afterAll(async () => { await w.close(); });

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);

describe('web addresses and field errors', () => {
  it('keeps www. and bare domains as https:// links', async () => {
    const a = await post(admin, '/accounts', { name: 'Web One', website: 'www.webone.in' }).expect(201);
    expect(a.body.website).toBe('https://www.webone.in');
    const b = await post(admin, '/accounts', { name: 'Web Two', website: ' webtwo.co.in/pricing ' }).expect(201);
    expect(b.body.website).toBe('https://webtwo.co.in/pricing');
    const c = await patch(admin, `/accounts/${a.body.id}`, { website: 'http://webone.in' }).set('If-Match', `"${a.body.version}"`).expect(200);
    expect(c.body.website).toBe('http://webone.in');
  });

  it('names the field and what to enter for every invalid value', async () => {
    const r = await post(admin, '/accounts', { website: 'not a site', email: 'nobody', employees: 'many', accountType: 7 }).expect(400);
    const byPath = Object.fromEntries(r.body.details.map((d: { path: string; message: string }) => [d.path, d.message]));
    expect(byPath).toMatchObject({
      name: 'Account name is required',
      website: 'Enter a web address like www.example.com',
      email: 'Enter an email address like name@company.com',
      employees: 'Enter a number',
    });
    await post(admin, '/accounts', { name: 'Bad', website: 'javascript:alert(1)' }).expect(400);
  });
});

describe('date filters', () => {
  const ist = (offsetDays: number) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
  const names = async (filter: object[]) => (await get(admin, `/deals?limit=200&filter=${encodeURIComponent(JSON.stringify([{ field: 'name', op: 'startsWith', value: 'Period ' }, ...filter]))}`).expect(200))
    .body.items.map((d: { name: string }) => d.name).sort();

  beforeAll(async () => {
    await post(admin, '/deals', { name: 'Period today', closingDate: ist(0) }).expect(201);
    await post(admin, '/deals', { name: 'Period yesterday', closingDate: ist(-1) }).expect(201);
    await post(admin, '/deals', { name: 'Period old', closingDate: ist(-400) }).expect(201);
  });

  it('takes today, yesterday, last n days, between and on, worked out in India time', async () => {
    expect(await names([{ field: 'closingDate', op: 'period', value: 'today' }])).toEqual(['Period today']);
    expect(await names([{ field: 'closingDate', op: 'period', value: 'yesterday' }])).toEqual(['Period yesterday']);
    expect(await names([{ field: 'closingDate', op: 'lastDays', value: 7 }])).toEqual(['Period today', 'Period yesterday']);
    expect(await names([{ field: 'closingDate', op: 'between', value: [ist(-1), ist(-1)] }])).toEqual(['Period yesterday']);
    expect(await names([{ field: 'closingDate', op: 'on', value: ist(-400) }])).toEqual(['Period old']);
    expect(await names([{ field: 'closingDate', op: 'lte', value: ist(-1) }])).toEqual(['Period old', 'Period yesterday']);
    // Date-time fields: every deal here was created today, India time.
    expect(await names([{ field: 'createdAt', op: 'period', value: 'today' }])).toHaveLength(3);
    expect(await names([{ field: 'createdAt', op: 'period', value: 'yesterday' }])).toEqual([]);
    expect(await names([{ field: 'createdAt', op: 'lte', value: ist(0) }])).toHaveLength(3);
  });

  it('refuses unknown periods and ranges on non-date fields', async () => {
    const f = (c: object) => get(admin, `/deals?filter=${encodeURIComponent(JSON.stringify([c]))}`);
    expect((await f({ field: 'closingDate', op: 'period', value: 'someday' }).expect(400)).body.code).toBe('INVALID_FILTER');
    await f({ field: 'name', op: 'period', value: 'today' }).expect(400);
    await f({ field: 'closingDate', op: 'between', value: ['2026-01-01'] }).expect(400);
  });
});

describe('metadata', () => {
  it('lists the modules a user can open, in sidebar order', async () => {
    const r = await get(admin, '/meta/modules').expect(200);
    expect(r.body.map((m: { module: string }) => m.module)).toEqual(['LEAD', 'CONTACT', 'ACCOUNT', 'DEAL', 'PRODUCT', 'QUOTE', 'SALES_ORDER', 'INVOICE', 'VENDOR', 'PURCHASE_ORDER', 'ASSET', 'TASK', 'MEETING', 'CALL']);
  });

  it('describes fields, leaving out the ones the profile hides', async () => {
    const adminMeta = await get(admin, '/meta/modules/account').expect(200);
    const execMeta = await get(exec, '/meta/modules/ACCOUNT').expect(200);
    const names = (b: { fields: { name: string }[] }) => b.fields.map((f) => f.name);
    expect(names(adminMeta.body)).toContain('creditLimit');
    expect(names(execMeta.body)).not.toContain('creditLimit');
    expect(adminMeta.body.related.map((r: { module: string }) => r.module)).toEqual(['CONTACT', 'DEAL', 'QUOTE', 'SALES_ORDER', 'INVOICE', 'ASSET']);
    expect(adminMeta.body.fields.find((f: { name: string }) => f.name === 'ownerId')).toMatchObject({ type: 'lookup', lookup: { module: 'USER' } });
  });
});

describe('leads', () => {
  it('keeps the full name, pages with a total, filters', async () => {
    const r = await post(exec, '/leads', { salutation: 'Mr.', firstName: 'Ravi', lastName: 'Kumar', company: 'Kumar Traders', leadSource: 'Website' }).expect(201);
    expect(r.body).toMatchObject({ name: 'Ravi Kumar', leadStatus: 'New', owner: { id: exec.id, name: 'Esha Exec' } });
    const renamed = await patch(exec, `/leads/${r.body.id}`, { firstName: 'Ravindra' }).expect(200);
    expect(renamed.body.name).toBe('Ravindra Kumar');

    for (const n of ['A', 'B', 'C']) await post(exec, '/leads', { lastName: `Paging ${n}`, leadSource: 'Cold Call' }).expect(201);
    const page = await get(exec, `/leads?count=true&limit=2&offset=0&sort=name&filter=${encodeURIComponent(JSON.stringify([{ field: 'leadSource', op: 'eq', value: 'Cold Call' }]))}`).expect(200);
    expect(page.body.total).toBe(3);
    expect(page.body.items.map((l: { name: string }) => l.name)).toEqual(['Paging A', 'Paging B']);
    const next = await get(exec, `/leads?limit=2&offset=2&sort=name&filter=${encodeURIComponent(JSON.stringify([{ field: 'leadSource', op: 'eq', value: 'Cold Call' }]))}`).expect(200);
    expect(next.body.items.map((l: { name: string }) => l.name)).toEqual(['Paging C']);
  });

  it('refuses unknown picklist values and setting Converted by hand', async () => {
    expect((await post(exec, '/leads', { lastName: 'X', leadSource: 'Pigeon' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await post(exec, '/leads', { lastName: 'X', leadStatus: 'Converted' }).expect(400)).body.details[0].path).toBe('leadStatus');
  });

  it('converts into an account, a contact and a deal, then locks the lead', async () => {
    const lead = await post(exec, '/leads', {
      firstName: 'Meera', lastName: 'Shah', company: 'Shah Exports', email: 'meera@shah.example', phone: '+91 98200 00000',
      gstin: KA_GSTIN, address: { line1: '5 Residency Rd', city: 'Bengaluru', stateCode: '29', pincode: '560025' },
    }).expect(201);
    const conv = await post(exec, `/leads/${lead.body.id}/convert`, { deal: { name: 'Shah Exports AMC', amount: '250000.00' } }).expect(200);

    const account = await get(exec, `/accounts/${conv.body.accountId}`).expect(200);
    expect(account.body).toMatchObject({ name: 'Shah Exports', gstin: KA_GSTIN, billingStateCode: '29' });
    const contact = await get(exec, `/contacts/${conv.body.contactId}`).expect(200);
    expect(contact.body).toMatchObject({ name: 'Meera Shah', email: 'meera@shah.example', account: { id: conv.body.accountId, name: 'Shah Exports' } });
    const deal = await get(exec, `/deals/${conv.body.dealId}`).expect(200);
    expect(deal.body).toMatchObject({ name: 'Shah Exports AMC', amount: '250000.00', stage: { name: 'Qualification' }, probability: 10 });

    const converted = await get(exec, `/leads/${lead.body.id}`).expect(200);
    expect(converted.body).toMatchObject({ leadStatus: 'Converted', convertedContactId: conv.body.contactId });
    expect((await patch(exec, `/leads/${lead.body.id}`, { company: 'Changed' }).expect(409)).body.code).toBe('LEAD_CONVERTED');
    expect((await post(exec, `/leads/${lead.body.id}/convert`, {}).expect(409)).body.code).toBe('LEAD_CONVERTED');

    // Related list on the account: its contacts.
    const related = await get(exec, `/contacts?filter=${encodeURIComponent(JSON.stringify([{ field: 'accountId', op: 'eq', value: conv.body.accountId }]))}`).expect(200);
    expect(related.body.items.map((c: { name: string }) => c.name)).toEqual(['Meera Shah']);
  });

  it('appears in global search', async () => {
    await post(exec, '/leads', { lastName: 'Search', company: 'Zebracorn Systems' }).expect(201);
    const r = await get(exec, '/search?q=zebracorn').expect(200);
    expect(r.body.items[0]).toMatchObject({ module: 'LEAD', title: 'Search', subtitle: 'Zebracorn Systems' });
  });
});

describe('deals', () => {
  it('blocks a move into a gated stage until the required fields are filled', async () => {
    const pipelines = await get(admin, '/pipelines').expect(200);
    const p = pipelines.body[0];
    const stages = p.stages.map((s: { id: string; name: string; kind: string; probability: number }) => ({
      id: s.id, name: s.name, kind: s.kind, probability: s.probability,
      requiredFields: s.name.startsWith('Proposal') ? ['amount', 'closingDate'] : [],
    }));
    await w.http().put(api(`/admin/pipelines/${p.id}`)).set(bearer(admin)).send({ name: p.name, stages }).expect(200);
    const proposal = stages.find((s: { name: string }) => s.name.startsWith('Proposal'));

    const deal = await post(admin, '/deals', { name: 'Gate test' }).expect(201);
    expect(deal.body.stage.name).toBe('Qualification');
    const blocked = await patch(admin, `/deals/${deal.body.id}`, { stageId: proposal.id }).expect(422);
    expect(blocked.body).toMatchObject({ code: 'STAGE_REQUIREMENTS', details: { fields: ['amount', 'closingDate'] } });
    const moved = await patch(admin, `/deals/${deal.body.id}`, { stageId: proposal.id, amount: '100000', closingDate: '2027-01-31' }).expect(200);
    expect(moved.body).toMatchObject({ stage: { name: proposal.name }, probability: 50, closingDate: '2027-01-31' });
  });

  it('refuses a stage removal while deals use it', async () => {
    const p = (await get(admin, '/pipelines').expect(200)).body[0];
    const stages = p.stages.filter((s: { name: string }) => !s.name.startsWith('Proposal'))
      .map((s: { id: string; name: string; kind: string; probability: number }) => ({ id: s.id, name: s.name, kind: s.kind, probability: s.probability }));
    expect((await w.http().put(api(`/admin/pipelines/${p.id}`)).set(bearer(admin)).send({ name: p.name, stages }).expect(409)).body.code).toBe('STAGE_IN_USE');
  });
});

describe('quotes, sales orders and invoices', () => {
  let kaAccount: string;
  let mhAccount: string;
  let product: string;

  beforeAll(async () => {
    kaAccount = (await post(admin, '/accounts', { name: 'Bengaluru Buyer', gstin: KA_GSTIN, billingStateCode: '29' }).expect(201)).body.id;
    mhAccount = (await post(admin, '/accounts', { name: 'Pune Buyer', gstin: MH_CUSTOMER, billingStateCode: '27' }).expect(201)).body.id;
    product = (await post(admin, '/products', { name: 'Microsoft 365 Business', category: 'Services', unitPrice: '10000.00', hsnSac: '997331', taxRate: '18' }).expect(201)).body.id;
  });

  const line = { productId: '', description: 'Microsoft 365 Business, 1 year', hsnSac: '997331', quantity: '2', unitPrice: '10000.00', discountPercent: '10', taxRate: '18' };

  it('works out IGST for another state, numbers the quote, keeps line ids', async () => {
    const q = await post(admin, '/quotes', {
      subject: 'M365 renewal', entityId, accountId: kaAccount, quoteDate: '2026-12-16', lines: [{ ...line, productId: product }],
    }).expect(201);
    expect(q.body).toMatchObject({
      number: 'QTMH/2627/00001', status: 'Draft', customerGstin: KA_GSTIN, placeOfSupply: '29', taxMode: 'INTER', supplyType: 'B2B',
      subTotal: '20000.00', discountTotal: '2000.00', taxableTotal: '18000.00', igstTotal: '3240.00', cgstTotal: '0.00', grandTotal: '21240.00',
      account: { name: 'Bengaluru Buyer' }, entity: { code: 'MH' },
    });
    expect(q.body.lines[0]).toMatchObject({ quantity: '2.000', taxable: '18000.00', igst: '3240.00', total: '21240.00', product: { name: 'Microsoft 365 Business' } });

    const lineId = q.body.lines[0].id;
    const edited = await patch(admin, `/quotes/${q.body.id}`, { lines: [{ ...line, productId: product, quantity: '3', id: lineId }] }).expect(200);
    expect(edited.body.lines[0]).toMatchObject({ id: lineId, quantity: '3.000', taxable: '27000.00' });
    expect(edited.body.grandTotal).toBe('31860.00');

    const tl = await get(admin, `/quotes/${q.body.id}/timeline`).expect(200);
    expect(tl.body.items.some((i: { changes: Record<string, unknown> | null }) => i.changes && 'quantity' in i.changes)).toBe(true);
  });

  it('splits CGST and SGST within the state', async () => {
    const q = await post(admin, '/quotes', {
      subject: 'Local', entityId, accountId: mhAccount, quoteDate: '2026-12-16', lines: [{ ...line, productId: product }],
    }).expect(201);
    expect(q.body).toMatchObject({ taxMode: 'INTRA', cgstTotal: '1620.00', sgstTotal: '1620.00', igstTotal: '0.00', grandTotal: '21240.00' });
  });

  it("fills addresses and GST details from the account when the form leaves them empty", async () => {
    const billing = { line1: '12 Park Street', city: 'Kolkata', stateCode: '19', pincode: '700016' };
    const shipping = { line1: 'Plot 4, Salt Lake', city: 'Kolkata', stateCode: '19', pincode: '700091' };
    const acct = (await post(admin, '/accounts', { name: 'Bengal Traders', billingStateCode: '19', billingAddress: billing, shippingAddress: shipping }).expect(201)).body.id;
    const q = await post(admin, '/quotes', {
      subject: 'Addresses', entityId, accountId: acct, quoteDate: '2026-12-16', billingAddress: null, shippingAddress: null, billingStateCode: null,
      lines: [{ description: 'Setup', quantity: '1', unitPrice: '100', taxRate: '18' }],
    }).expect(201);
    expect(q.body).toMatchObject({ billingAddress: billing, shippingAddress: shipping, billingStateCode: '19', shippingStateCode: '19', taxMode: 'INTER' });
    // Addresses typed on the document win.
    const own = { line1: '1 Other Road', city: 'Howrah', stateCode: '19', pincode: '711101' };
    const q2 = await post(admin, '/quotes', {
      subject: 'Own address', entityId, accountId: acct, quoteDate: '2026-12-16', shippingAddress: own,
      lines: [{ description: 'Setup', quantity: '1', unitPrice: '100', taxRate: '18' }],
    }).expect(201);
    expect(q2.body).toMatchObject({ billingAddress: billing, shippingAddress: own });
  });

  it('only lets users issue from GSTINs granted to them', async () => {
    const r = await post(exec, '/quotes', { subject: 'Not mine', entityId, accountId: kaAccount, quoteDate: '2026-12-16' }).expect(400);
    expect(r.body.details[0].path).toBe('entityId');
  });

  it('converts quote → sales order → invoice, issues the invoice and then locks it', async () => {
    const q = await post(admin, '/quotes', {
      subject: 'Dell laptops', entityId, accountId: kaAccount, quoteDate: '2026-12-16',
      lines: [{ description: 'Dell Latitude 5440', hsnSac: '84713010', isService: false, quantity: '1', unitPrice: '65000.00', taxRate: '18' }],
    }).expect(201);
    const so = await post(admin, `/quotes/${q.body.id}/convert`, { to: 'SALES_ORDER' }).expect(201);
    expect(so.body).toMatchObject({ number: expect.stringMatching(/^SOMH\/\d{4}\/00001$/), quote: { id: q.body.id }, grandTotal: '76700.00' });
    expect(so.body.lines).toHaveLength(1);

    const inv = await post(admin, `/sales-orders/${so.body.id}/convert`, { to: 'INVOICE' }).expect(201);
    expect(inv.body).toMatchObject({ status: 'Draft', number: null, salesOrder: { id: so.body.id }, quote: { id: q.body.id }, grandTotal: '76700.00' });

    const issued = await post(admin, `/invoices/${inv.body.id}/issue`, { invoiceDate: '2026-12-17' }).expect(200);
    expect(issued.body).toMatchObject({ status: 'Issued', number: 'INVMH/2627/00001', invoiceDate: '2026-12-17' });
    expect((await post(admin, `/invoices/${inv.body.id}/issue`, {}).expect(409)).body.code).toBe('ALREADY_ISSUED');

    expect((await patch(admin, `/invoices/${inv.body.id}`, { lines: [] }).expect(409)).body.code).toBe('INVOICE_ISSUED');
    await patch(admin, `/invoices/${inv.body.id}`, { notes: 'Delivered on 18 Dec' }).expect(200);
    expect((await w.http().delete(api(`/invoices/${inv.body.id}`)).set(bearer(admin)).expect(409)).body.code).toBe('INVOICE_ISSUED');

    // The database refuses too, whatever the code path.
    await expect(
      w.as(admin, 'Administrator', 'ceo', () => w.db.tx((tx) => tx.invoice.update({ where: { id: inv.body.id }, data: { grandTotal: 1 } }))),
    ).rejects.toThrow(/cannot change/);
  });

  it('keeps the owner and the account, contact and deal through conversions, whoever converts', async () => {
    const lead = await post(exec, '/leads', { firstName: 'Ravi', lastName: 'Owner', company: 'Owner Traders', address: { line1: '1 Link Rd', city: 'Mumbai', stateCode: '27', pincode: '400001' } }).expect(201);
    const conv = await post(admin, `/leads/${lead.body.id}/convert`, { deal: { name: 'Owner Traders licences' } }).expect(200);
    for (const path of [`/accounts/${conv.body.accountId}`, `/contacts/${conv.body.contactId}`]) {
      expect((await get(admin, path).expect(200)).body.owner).toMatchObject({ id: exec.id });
    }
    const deal = (await get(admin, `/deals/${conv.body.dealId}`).expect(200)).body;
    expect(deal).toMatchObject({ owner: { id: exec.id }, account: { id: conv.body.accountId }, contact: { id: conv.body.contactId } });

    // The admin raises the quote for the exec's deal, then converts it: the order and invoice stay the exec's.
    const q = await post(admin, '/quotes', {
      subject: 'Owner quote', entityId, accountId: conv.body.accountId, contactId: conv.body.contactId, dealId: deal.id, ownerId: exec.id, quoteDate: '2026-12-16',
      lines: [{ description: 'Support', hsnSac: '998313', quantity: '1', unitPrice: '1000.00', taxRate: '18' }],
    }).expect(201);
    const so = (await post(admin, `/quotes/${q.body.id}/convert`, { to: 'SALES_ORDER' }).expect(201)).body;
    expect(so).toMatchObject({
      owner: { id: exec.id }, account: { id: conv.body.accountId }, contact: { id: conv.body.contactId }, deal: { id: deal.id }, quote: { id: q.body.id },
    });
    const inv = (await post(admin, `/sales-orders/${so.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect(inv).toMatchObject({ owner: { id: exec.id }, account: { id: conv.body.accountId }, contact: { id: conv.body.contactId }, deal: { id: deal.id }, salesOrder: { id: so.id }, quote: { id: q.body.id } });
    // The deal lists its invoices; an invoice made by hand and linked to the order later gets the deal too.
    const manualInv = (await post(admin, '/invoices', { subject: 'By hand', entityId, accountId: conv.body.accountId, invoiceDate: '2026-12-17' }).expect(201)).body;
    expect((await patch(admin, `/invoices/${manualInv.id}`, { salesOrderId: so.id }).expect(200)).body.deal).toMatchObject({ id: deal.id });
    const dealInvoices = (await get(admin, `/invoices?filter=${encodeURIComponent(JSON.stringify([{ field: 'dealId', op: 'eq', value: deal.id }]))}`).expect(200)).body.items;
    expect(dealInvoices.map((i: { id: string }) => i.id).sort()).toEqual([inv.id, manualInv.id].sort());
    expect((await get(admin, '/meta/modules/DEAL').expect(200)).body.related.map((r: { module: string }) => r.module)).toContain('INVOICE');
    const vendorId = (await post(admin, '/vendors', { name: 'Owner Supplies', billingStateCode: '27' }).expect(201)).body.id;
    expect((await post(admin, `/sales-orders/${so.id}/purchase-order`, { vendorId }).expect(201)).body.owner).toMatchObject({ id: exec.id });
    // An order made by hand and linked to the quote later gets the quote's deal and contact.
    const manual = (await post(admin, '/sales-orders', {
      subject: 'Linked later', entityId, accountId: conv.body.accountId, orderDate: '2026-12-16',
      lines: [{ description: 'Support', hsnSac: '998313', quantity: '1', unitPrice: '1000.00', taxRate: '18' }],
    }).expect(201)).body;
    expect(manual.deal).toBeNull();
    const linked = (await patch(admin, `/sales-orders/${manual.id}`, { quoteId: q.body.id }).expect(200)).body;
    expect(linked).toMatchObject({ quote: { id: q.body.id }, deal: { id: deal.id }, contact: { id: conv.body.contactId } });
    // A record created directly belongs to whoever creates it.
    expect((await post(admin, '/quotes', { subject: 'Mine', entityId, accountId: conv.body.accountId, quoteDate: '2026-12-16' }).expect(201)).body.owner).toMatchObject({ id: admin.id });
  });

  it('will not issue an invoice without lines', async () => {
    const inv = await post(admin, '/invoices', { subject: 'Empty', entityId, accountId: kaAccount, invoiceDate: '2026-12-17' }).expect(201);
    expect((await post(admin, `/invoices/${inv.body.id}/issue`, {}).expect(422)).body.code).toBe('NO_LINES');
  });
});
