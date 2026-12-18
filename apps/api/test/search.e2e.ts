import { toTsQuery } from '../src/core/search/search.service';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser, manager: TestUser, owner: TestUser, peer: TestUser, noAccess: TestUser;
let acmeId: string;

const search = (u: TestUser, q: string, extra = '') =>
  w.http().get(`/api/v1/search?q=${encodeURIComponent(q)}${extra}`).set(bearer(u));
const titles = async (u: TestUser, q: string) => (await search(u, q).expect(200)).body.items.map((h: { title: string }) => h.title);

beforeAll(async () => {
  w = await createWorld();
  const noAccessProfile = await w.db.tx((tx) =>
    tx.profile.create({ data: { tenantId: w.tenant.tenantId, name: 'Nothing', systemPermissions: [] } }), { tenantId: w.tenant.tenantId });
  w.tenant.profiles.Nothing = noAccessProfile.id;
  [admin, manager, owner, peer, noAccess] = await Promise.all([
    w.user({ role: 'ceo', profile: 'Administrator' }),
    w.user({ role: 'ceo/sales', profile: 'Sales Manager' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Nothing' }),
  ]);
  await w.http().post('/api/v1/admin/custom-fields').set(bearer(admin))
    .send({ module: 'ACCOUNT', apiName: 'erp_code', label: 'ERP code', type: 'TEXT' }).expect(201);
  await w.http().post('/api/v1/admin/custom-fields').set(bearer(admin))
    .send({ module: 'ACCOUNT', apiName: 'secret_note', label: 'Secret note', type: 'TEXT' }).expect(201);
  await w.db.tx((tx) => tx.profileFieldPermission.create({
    data: { tenantId: w.tenant.tenantId, profileId: w.tenant.profiles['Sales Executive']!, module: 'ACCOUNT', field: 'customFields.secret_note', access: 'HIDDEN' },
  }), { tenantId: w.tenant.tenantId });

  const acme = await w.http().post('/api/v1/accounts').set(bearer(owner)).send({
    name: 'Acme Infotech Private Limited', gstin: '27AAACR5055K1Z7', industry: 'IT services',
    customFields: { erp_code: 'ERPX42' },
  }).expect(201);
  acmeId = acme.body.id;
  await w.http().patch(`/api/v1/accounts/${acmeId}`).set(bearer(admin)).send({ customFields: { secret_note: 'zebracrossing' } }).expect(200);
  await w.http().post('/api/v1/accounts').set(bearer(peer)).send({ name: 'Bharat Steel Works', industry: 'Manufacturing' }).expect(201);
});
afterAll(async () => { await w.close(); });

describe('matching', () => {
  it('finds by word prefix, anywhere in the name', async () => {
    expect(await titles(owner, 'acme')).toEqual(['Acme Infotech Private Limited']);
    expect(await titles(owner, 'info')).toEqual(['Acme Infotech Private Limited']);
    expect(await titles(owner, 'acme priv')).toEqual(['Acme Infotech Private Limited']);
  });

  it('tolerates a typo in the name', async () => {
    expect(await titles(owner, 'Acme Infotek')).toEqual(['Acme Infotech Private Limited']);
  });

  it('finds by GSTIN and by a custom field value', async () => {
    expect(await titles(owner, '27AAACR5055K1Z7')).toEqual(['Acme Infotech Private Limited']);
    expect(await titles(owner, 'erpx42')).toEqual(['Acme Infotech Private Limited']);
  });

  it('returns module, id and a subtitle', async () => {
    const r = await search(owner, 'acme').expect(200);
    expect(r.body.items[0]).toMatchObject({ module: 'ACCOUNT', recordId: acmeId, subtitle: '27AAACR5055K1Z7' });
  });

  it('caps hits per module for results grouped by module', async () => {
    for (const n of [1, 2, 3]) await w.http().post('/api/v1/leads').set(bearer(admin)).send({ lastName: `Kestrel lead ${n}`, company: 'Kestrel' }).expect(201);
    await w.http().post('/api/v1/accounts').set(bearer(admin)).send({ name: 'Kestrel Systems' }).expect(201);
    const all = (await search(admin, 'kestrel', '&limit=2').expect(200)).body.items;
    expect(all).toHaveLength(2);
    const grouped = (await search(admin, 'kestrel', '&perModule=2').expect(200)).body.items;
    const count = (m: string) => grouped.filter((h: { module: string }) => h.module === m).length;
    expect([count('LEAD'), count('ACCOUNT')]).toEqual([2, 1]);
    await search(admin, 'kestrel', '&perModule=99').expect(400);
  });

  it('follows renames and drops deleted records', async () => {
    const a = await w.http().post('/api/v1/accounts').set(bearer(owner)).send({ name: 'Quasar Labs' }).expect(201);
    expect(await titles(owner, 'quasar')).toEqual(['Quasar Labs']);
    await w.http().patch(`/api/v1/accounts/${a.body.id}`).set(bearer(owner)).send({ name: 'Nebula Labs' }).expect(200);
    expect(await titles(owner, 'quasar')).toEqual([]);
    expect(await titles(owner, 'nebula')).toEqual(['Nebula Labs']);
    await w.http().delete(`/api/v1/accounts/${a.body.id}`).set(bearer(owner)).expect(204);
    expect(await titles(owner, 'nebula')).toEqual([]);
  });

  it('validates the query', async () => {
    await search(owner, 'a').expect(400);
    expect((await search(owner, '!!').expect(200)).body.items).toEqual([]);
    expect(toTsQuery("o'brien & co:*")).toBe('o:* & brien:* & co:*');
  });
});

describe('permissions', () => {
  it('uses the same scope as the list view', async () => {
    expect(await titles(owner, 'bharat')).toEqual([]); // the peer's account
    expect(await titles(peer, 'acme')).toEqual([]);
    expect(await titles(manager, 'acme')).toEqual(['Acme Infotech Private Limited']);
    expect(await titles(manager, 'bharat')).toEqual(['Bharat Steel Works']);
  });

  it('skips modules the profile cannot view', async () => {
    expect(await titles(noAccess, 'acme')).toEqual([]);
  });

  it('does not match on fields the profile hides', async () => {
    expect(await titles(owner, 'zebracrossing')).toEqual([]);
    expect(await titles(manager, 'zebracrossing')).toEqual(['Acme Infotech Private Limited']);
  });

  it('a record share makes it findable', async () => {
    await w.db.tx((tx) => tx.recordShare.create({
      data: { tenantId: w.tenant.tenantId, module: 'ACCOUNT', recordId: acmeId, userId: peer.id, access: 'READ', createdBy: owner.id },
    }), { tenantId: w.tenant.tenantId });
    expect(await titles(peer, 'acme')).toEqual(['Acme Infotech Private Limited']);
  });

  it('never crosses tenants', async () => {
    const other = await createWorld();
    try {
      const otherAdmin = await other.user({ role: 'ceo', profile: 'Administrator' });
      const r = await other.http().get('/api/v1/search?q=acme').set(bearer(otherAdmin)).expect(200);
      expect(r.body.items).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it('the app role cannot write the index directly', async () => {
    await expect(
      w.db.tx((tx) => tx.$executeRaw`DELETE FROM "SearchDocument"`, { tenantId: w.tenant.tenantId }),
    ).rejects.toThrow(/permission denied/);
  });
});
