import { TEST_OUTBOX } from '../src/core/mail/mail.service';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let entityId: string;
let accountId: string;
let contactId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const patch = (u: TestUser, path: string, version: number, body: object) => w.http().patch(api(path)).set(bearer(u)).set('If-Match', `"${version}"`).send(body);
const binary = (u: TestUser, path: string) => get(u, path).buffer(true).parse((res, cb) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
});

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  entityId = (await post(admin, '/admin/issuing-entities', {
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201)).body.id;
  await w.http().put(api(`/admin/issuing-entities/${entityId}/users`)).set(bearer(admin)).send({ userIds: [admin.id, exec.id] }).expect(200);
  accountId = (await post(admin, '/accounts', { name: 'Pune Traders', billingStateCode: '27', email: 'accounts@pune.example', ownerId: exec.id }).expect(201)).body.id;
  contactId = (await post(admin, '/contacts', { firstName: 'Ravi', lastName: 'Kulkarni', email: 'ravi@pune.example', accountId, ownerId: exec.id }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

const newQuote = () => post(exec, '/quotes', {
  subject: 'Laptops', entityId, accountId, contactId, quoteDate: '2026-12-20', validUntil: '2027-01-19',
  lines: [{ description: 'Laptop', quantity: '2', unitPrice: '50000', taxRate: '18', hsnSac: '847130', isService: false }],
}).expect(201);

describe('emailing a quote', () => {
  it('drafts an email to the contact, then sends it with the quote PDF and marks the draft quote Sent', async () => {
    const quote = (await newQuote()).body;
    const draft = (await get(exec, `/quotes/${quote.id}/email-draft`).expect(200)).body;
    expect(draft).toMatchObject({ to: ['ravi@pune.example'], cc: [], missingEmail: false, replyTo: exec.email });
    expect(draft.subject).toBe(`Quotation ${quote.number} from Acme Maharashtra Pvt Ltd`);
    expect(draft.message).toMatch(/^Dear Ravi,\n\nPlease find attached our quotation .+ for Laptops, for a total of Rs\. 1,18,000\.00, valid until 19-Jan-2027\./);

    expect((await post(exec, `/quotes/${quote.id}/email`, { ...draft, to: ['not-an-email'] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    const before = TEST_OUTBOX.length;
    const sent = (await post(exec, `/quotes/${quote.id}/email`, { to: draft.to, cc: ['boss@pune.example'], subject: draft.subject, message: 'Hello <b>Ravi</b>\n\nSee attached.' }).expect(201)).body;
    expect(sent).toMatchObject({ status: 'SENT', revision: 1, markedSent: true });

    const mail = TEST_OUTBOX[before]!;
    expect(mail).toMatchObject({ to: ['ravi@pune.example'], cc: ['boss@pune.example'], replyTo: exec.email, fromName: 'Esha Exec (Acme Maharashtra Pvt Ltd)', subject: draft.subject });
    expect(mail.html).toContain('Hello &lt;b&gt;Ravi&lt;/b&gt;');
    expect(mail.attachments![0]!.filename).toBe(`${String(quote.number).replace(/[^\w.-]+/g, '-')}-v1.pdf`);
    expect(mail.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');

    expect((await get(exec, `/quotes/${quote.id}`).expect(200)).body.status).toBe('Sent');
    const emails = (await get(exec, `/quotes/${quote.id}/emails`).expect(200)).body.items;
    expect(emails).toMatchObject([{ toAddresses: ['ravi@pune.example'], ccAddresses: ['boss@pune.example'], quoteRevision: 1, status: 'SENT', sentBy: { name: 'Esha Exec' } }]);
    const timeline = (await get(exec, `/quotes/${quote.id}/timeline`).expect(200)).body.items;
    expect(timeline.map((i: { action: string }) => i.action)).toEqual(expect.arrayContaining(['EMAIL_SENT', 'QUOTE_VERSION']));
  });

  it('sends the same version again when nothing changed, and a new version after an edit', async () => {
    const quote = (await newQuote()).body;
    const body = { to: ['ravi@pune.example'], subject: 'Quote', message: 'Attached.' };
    expect((await post(exec, `/quotes/${quote.id}/email`, body).expect(201)).body.revision).toBe(1);
    expect((await post(exec, `/quotes/${quote.id}/email`, body).expect(201)).body.revision).toBe(1);
    const current = (await get(exec, `/quotes/${quote.id}`).expect(200)).body;
    await patch(exec, `/quotes/${quote.id}`, current.version, { subject: 'Laptops and bags' }).expect(200);
    expect((await post(exec, `/quotes/${quote.id}/email`, body).expect(201)).body.revision).toBe(2);
  });

  it('starts with the account email when the quote has no contact, and says when there is none', async () => {
    const quote = (await post(exec, '/quotes', { subject: 'No contact', entityId, accountId, quoteDate: '2026-12-20' }).expect(201)).body;
    expect((await get(exec, `/quotes/${quote.id}/email-draft`).expect(200)).body.to).toEqual(['accounts@pune.example']);
    const bare = (await post(admin, '/accounts', { name: 'No Mail Co', billingStateCode: '27' }).expect(201)).body.id;
    const q2 = (await post(admin, '/quotes', { subject: 'Nobody', entityId, accountId: bare, quoteDate: '2026-12-20' }).expect(201)).body;
    expect((await get(admin, `/quotes/${q2.id}/email-draft`).expect(200)).body).toMatchObject({ to: [], missingEmail: true, message: expect.stringMatching(/^Dear Sir\/Madam,/) });
  });
});

describe('emailing an invoice', () => {
  it('needs the invoice issued, then sends the tax invoice PDF, which can also be downloaded', async () => {
    const quote = (await newQuote()).body;
    const inv = (await post(admin, `/quotes/${quote.id}/convert`, { to: 'INVOICE' }).expect(201)).body;
    expect((await get(admin, `/invoices/${inv.id}/email-draft`).expect(409)).body.code).toBe('INVOICE_NOT_ISSUED');
    expect((await post(admin, `/invoices/${inv.id}/email`, { to: ['ravi@pune.example'], subject: 'x', message: 'y' }).expect(409)).body.code).toBe('INVOICE_NOT_ISSUED');
    await get(admin, `/invoices/${inv.id}/pdf`).expect(409);

    const issued = (await post(admin, `/invoices/${inv.id}/issue`).expect(200)).body;
    const draft = (await get(admin, `/invoices/${inv.id}/email-draft`).expect(200)).body;
    expect(draft.subject).toBe(`Invoice ${issued.number} from Acme Maharashtra Pvt Ltd`);
    expect(draft.message).toMatch(/Please find attached invoice .+ dated .+ for Rs\. 1,18,000\.00/);
    const before = TEST_OUTBOX.length;
    expect((await post(admin, `/invoices/${inv.id}/email`, { to: draft.to, subject: draft.subject, message: draft.message }).expect(201)).body).toMatchObject({ status: 'SENT', revision: null });
    const mail = TEST_OUTBOX[before]!;
    expect(mail.attachments![0]!.filename).toBe(`${String(issued.number).replace(/[^\w.-]+/g, '-')}.pdf`);

    const pdf = await binary(admin, `/invoices/${inv.id}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await get(admin, `/invoices/${inv.id}/emails`).expect(200)).body.items).toHaveLength(1);
  });
});
