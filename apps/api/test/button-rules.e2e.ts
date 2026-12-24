import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo', profile: 'Sales Executive', name: 'Ravi Rep' });
});
afterAll(async () => { await w.close(); });

describe('button rules', () => {
  it('lists every module with its buttons, actions included', async () => {
    const list = (await get(admin, '/admin/button-rules').expect(200)).body;
    const quote = list.find((m: { module: string }) => m.module === 'QUOTE');
    expect(quote.buttons.map((b: { button: string }) => b.button)).toEqual(['new', 'edit', 'clone', 'delete', 'export', 'email', 'pdf', 'convertToSalesOrder', 'convertToInvoice']);
    expect(quote.buttons[0]).toEqual({ button: 'new', label: 'New / Create', everyone: false, profileIds: [] });
    await get(exec, '/admin/button-rules').expect(403);
  });

  it('turns a button off for some profiles or everyone, and back on', async () => {
    const profiles = (await get(admin, '/admin/access/profiles').expect(200)).body as { id: string; name: string }[];
    const execProfile = profiles.find((p) => p.name === 'Sales Executive')!.id;

    await put(admin, '/admin/button-rules/quote/new', { everyone: false, profileIds: [execProfile] }).expect(200);
    expect((await get(exec, '/auth/me').expect(200)).body.buttonsOff).toEqual(['QUOTE:new']);
    expect((await get(admin, '/auth/me').expect(200)).body.buttonsOff).toEqual([]);
    expect((await get(exec, '/meta/modules/QUOTE').expect(200)).body.buttons).toMatchObject({ new: false, edit: true, convertToInvoice: true });
    expect((await get(admin, '/meta/modules/QUOTE').expect(200)).body.buttons.new).toBe(true);

    await put(admin, '/admin/button-rules/INVOICE/new', { everyone: true, profileIds: [execProfile] }).expect(200);
    expect((await get(admin, '/auth/me').expect(200)).body.buttonsOff).toEqual(['INVOICE:new']);
    const rules = (await get(admin, '/admin/button-rules').expect(200)).body;
    expect(rules.find((m: { module: string }) => m.module === 'INVOICE').buttons.find((b: { button: string }) => b.button === 'new'))
      .toMatchObject({ everyone: true, profileIds: [] });

    // Neither everyone nor profiles: shown to all again.
    await put(admin, '/admin/button-rules/INVOICE/new', { everyone: false, profileIds: [] }).expect(200);
    await put(admin, '/admin/button-rules/QUOTE/new', { everyone: false }).expect(200);
    expect((await get(exec, '/auth/me').expect(200)).body.buttonsOff).toEqual([]);
  });

  it('refuses unknown buttons, modules and profiles', async () => {
    await put(admin, '/admin/button-rules/QUOTE/issue', { everyone: true }).expect(400);
    await put(admin, '/admin/button-rules/NOPE/new', { everyone: true }).expect(404);
    await put(admin, '/admin/button-rules/QUOTE/new', { everyone: false, profileIds: ['72f988bf-86f1-41af-91ab-2d7cd011db47'] }).expect(400);
    await put(exec, '/admin/button-rules/QUOTE/new', { everyone: true }).expect(403);
  });
});
