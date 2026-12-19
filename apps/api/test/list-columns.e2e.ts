import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/** List page columns: each user's own order, the organisation's default, and the built-in default. */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const url = '/api/v1/meta/modules/LEAD/list-columns';
const get = (u: TestUser) => w.http().get(url).set(bearer(u));
const put = (u: TestUser, body: object) => w.http().put(url).set(bearer(u)).send(body);
const del = (u: TestUser, scope = 'me') => w.http().delete(`${url}?scope=${scope}`).set(bearer(u));

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
});
afterAll(async () => { await w.close(); });

describe('list columns', () => {
  it('starts from the built-in list fields', async () => {
    const r = (await get(exec).expect(200)).body;
    expect(r).toMatchObject({ source: 'system', canManageDefault: false });
    expect(r.columns.length).toBeGreaterThan(0);
    expect(r.columns).toEqual(r.defaultColumns);
  });

  it('keeps each user’s own columns in their order, apart from everyone else', async () => {
    const mine = (await put(exec, { columns: ['email', 'lastName', 'company'] }).expect(200)).body;
    expect(mine).toMatchObject({ source: 'user', columns: ['email', 'lastName', 'company'] });
    expect((await get(admin).expect(200)).body.source).toBe('system');

    await put(exec, { columns: ['email', 'email'] }).expect(400);
    await put(exec, { columns: ['nope'] }).expect(400);
    await put(exec, { columns: [] }).expect(400);
    await put(exec, { columns: ['description'] }).expect(400); // a text area does not fit a list cell
  });

  it('lets an admin set the default for everyone who has not chosen their own', async () => {
    await put(exec, { columns: ['email'], scope: 'org' }).expect(403);
    await del(exec, 'org').expect(403);
    const org = (await put(admin, { columns: ['lastName', 'leadStatus'], scope: 'org' }).expect(200)).body;
    expect(org).toMatchObject({ canManageDefault: true, hasOrgDefault: true, defaultColumns: ['lastName', 'leadStatus'] });
    // The admin had no columns of their own, so the default is theirs too; the exec keeps their own.
    expect(org).toMatchObject({ source: 'org', columns: ['lastName', 'leadStatus'] });
    expect((await get(exec).expect(200)).body).toMatchObject({ source: 'user', columns: ['email', 'lastName', 'company'], defaultColumns: ['lastName', 'leadStatus'] });

    // Back to the default: the exec now gets the organisation's; clearing that brings the built-in one back.
    expect((await del(exec).expect(200)).body).toMatchObject({ source: 'org', columns: ['lastName', 'leadStatus'] });
    expect((await del(admin, 'org').expect(200)).body.source).toBe('system');
  });
});
