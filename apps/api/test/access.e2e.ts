import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/**
 * Permission matrix for the reference module: every endpoint × {admin, owner, peer, subordinate manager,
 * read-only, no-access}. Out-of-scope records answer 404; a missing module permission answers 403.
 */
let w: TestWorld;
let admin: TestUser, manager: TestUser, owner: TestUser, peer: TestUser, readOnly: TestUser, noAccess: TestUser, finance: TestUser;
let accountId: string;

const api = (path: string) => `/api/v1/accounts${path}`;

beforeAll(async () => {
  w = await createWorld();
  const noAccessProfile = await w.db.tx((tx) =>
    tx.profile.create({ data: { tenantId: w.tenant.tenantId, name: 'No Access', systemPermissions: [] } }),
    { tenantId: w.tenant.tenantId });
  w.tenant.profiles['No Access'] = noAccessProfile.id;

  [admin, manager, owner, peer, readOnly, noAccess, finance] = await Promise.all([
    w.user({ role: 'ceo', profile: 'Administrator' }),
    w.user({ role: 'ceo/sales', profile: 'Sales Manager' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' }),
    w.user({ role: 'ceo/finance', profile: 'Read Only' }),
    w.user({ role: 'ceo/sales/exec', profile: 'No Access' }),
    w.user({ role: 'ceo/finance', profile: 'Finance' }),
  ]);
  const res = await w.http().post(api('')).set(bearer(owner)).send({ name: 'Acme Infotech', gstin: '27AAACR5055K1Z7', billingStateCode: '27' }).expect(201);
  accountId = res.body.id;
  // Credit limit set by a manager (executives cannot touch it).
  await w.http().patch(api(`/${accountId}`)).set(bearer(manager)).send({ creditLimit: '500000.00' }).expect(200);
});
afterAll(async () => { await w.close(); });

describe('view', () => {
  it.each([
    ['admin', () => admin, 200],
    ['owner', () => owner, 200],
    ['subordinate manager', () => manager, 200],
    ['read-only', () => readOnly, 200],
    ['finance (scope ALL)', () => finance, 200],
    ['peer', () => peer, 404],
    ['no-access', () => noAccess, 403],
  ])('%s → %s', async (_name, who, status) => {
    await w.http().get(api(`/${accountId}`)).set(bearer(who())).expect(status);
  });

  it('lists only rows in scope', async () => {
    const ids = async (u: TestUser) => (await w.http().get(api('')).set(bearer(u)).expect(200)).body.items.map((a: { id: string }) => a.id);
    expect(await ids(owner)).toContain(accountId);
    expect(await ids(manager)).toContain(accountId);
    expect(await ids(peer)).not.toContain(accountId);
    await w.http().get(api('')).set(bearer(noAccess)).expect(403);
  });

  it('paginates with a cursor and chooses columns', async () => {
    for (let i = 0; i < 3; i++) await w.http().post(api('')).set(bearer(admin)).send({ name: `Page test ${i}` }).expect(201);
    const first = await w.http().get(api('?limit=2&q=page test&fields=name')).set(bearer(admin)).expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(Object.keys(first.body.items[0]).sort()).toEqual(['id', 'name', 'owner', 'version']);
    const second = await w.http().get(api(`?limit=2&q=page test&cursor=${first.body.nextCursor}`)).set(bearer(admin)).expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
  });
});

describe('edit', () => {
  it.each([
    ['owner', () => owner, 200],
    ['subordinate manager', () => manager, 200],
    ['admin', () => admin, 200],
    ['peer', () => peer, 404],
    ['read-only (no edit permission)', () => readOnly, 403],
    ['no-access', () => noAccess, 403],
  ])('%s → %s', async (_name, who, status) => {
    await w.http().patch(api(`/${accountId}`)).set(bearer(who())).send({ industry: 'IT services' }).expect(status);
  });

  it('refuses a stale version with 409', async () => {
    const cur = await w.http().get(api(`/${accountId}`)).set(bearer(owner)).expect(200);
    await w.http().patch(api(`/${accountId}`)).set(bearer(owner)).set('If-Match', `"${cur.body.version}"`).send({ phone: '1' }).expect(200);
    const stale = await w.http().patch(api(`/${accountId}`)).set(bearer(owner)).set('If-Match', `"${cur.body.version}"`).send({ phone: '2' }).expect(409);
    expect(stale.body.code).toBe('STALE_VERSION');
  });

  it('validates input', async () => {
    const r = await w.http().post(api('')).set(bearer(owner)).send({ name: 'X', gstin: '27AAACR5055K1Z8' }).expect(400);
    expect(r.body.code).toBe('VALIDATION_FAILED');
    await w.http().post(api('')).set(bearer(owner)).send({ name: 'X', creditLimit: 1000 }).expect(400); // amounts are strings
    await w.http().post(api('')).set(bearer(owner)).send({ name: 'X', unknownField: 1 }).expect(400);
  });
});

describe('field access', () => {
  it('removes HIDDEN fields from responses', async () => {
    const asOwner = await w.http().get(api(`/${accountId}`)).set(bearer(owner)).expect(200);
    expect(asOwner.body).not.toHaveProperty('creditLimit');
    const asManager = await w.http().get(api(`/${accountId}`)).set(bearer(manager)).expect(200);
    expect(asManager.body.creditLimit).toBe('500000.00');
    const list = await w.http().get(api('')).set(bearer(owner)).expect(200);
    expect(list.body.items[0]).not.toHaveProperty('creditLimit');
  });

  it('refuses writes to fields the profile cannot change', async () => {
    const r = await w.http().patch(api(`/${accountId}`)).set(bearer(owner)).send({ creditLimit: '1.00' }).expect(400);
    expect(r.body).toMatchObject({ code: 'FIELD_READ_ONLY', details: { fields: ['creditLimit'] } });
    await w.http().post(api('')).set(bearer(owner)).send({ name: 'Y', creditLimit: '1.00' }).expect(400);
  });
});

describe('sharing', () => {
  it('a manual READ share lets a peer view but not edit', async () => {
    await w.db.tx((tx) => tx.recordShare.create({
      data: { tenantId: w.tenant.tenantId, module: 'ACCOUNT', recordId: accountId, userId: peer.id, access: 'READ', createdBy: owner.id },
    }), { tenantId: w.tenant.tenantId });
    await w.http().get(api(`/${accountId}`)).set(bearer(peer)).expect(200);
    const edit = await w.http().patch(api(`/${accountId}`)).set(bearer(peer)).send({ phone: '3' }).expect(403);
    expect(edit.body.code).toBe('READ_ONLY_RECORD');
  });

  it('a sharing rule opens a role subtree to another role', async () => {
    const fin = await w.http().post(api('')).set(bearer(finance)).send({ name: 'Finance-owned' });
    // Finance cannot create accounts in the starter profile; the admin creates one owned by finance instead.
    expect(fin.status).toBe(403);
    const acc = await w.http().post(api('')).set(bearer(admin)).send({ name: 'Finance-owned', ownerId: finance.id }).expect(201);
    await w.http().get(api(`/${acc.body.id}`)).set(bearer(manager)).expect(404);
    await w.db.tx((tx) => tx.sharingRule.create({
      data: { tenantId: w.tenant.tenantId, module: 'ACCOUNT', name: 'Finance → Sales', sourceRolePath: 'ceo/finance', targetRolePath: 'ceo/sales', access: 'READ' },
    }), { tenantId: w.tenant.tenantId });
    await w.http().get(api(`/${acc.body.id}`)).set(bearer(manager)).expect(200);
    await w.http().get(api(`/${acc.body.id}`)).set(bearer(owner)).expect(200); // ceo/sales/exec is under ceo/sales
  });
});

describe('delete', () => {
  it.each([
    ['peer (holds only a read share by now)', () => peer, 403],
    ['read-only', () => readOnly, 403],
    ['no-access', () => noAccess, 403],
  ])('%s → %s', async (_name, who, status) => {
    await w.http().delete(api(`/${accountId}`)).set(bearer(who())).expect(status);
  });

  it('owner soft-deletes; the record then answers 404', async () => {
    await w.http().delete(api(`/${accountId}`)).set(bearer(owner)).expect(204);
    await w.http().get(api(`/${accountId}`)).set(bearer(admin)).expect(404);
  });
});
