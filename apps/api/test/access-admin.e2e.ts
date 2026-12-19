import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/** Settings → Profiles and roles: the hierarchy, data visibility along it, and custom profiles with their rights. */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);
const del = (u: TestUser, path: string) => w.http().delete(api(path)).set(bearer(u));

interface RoleRow { id: string; name: string; path: string; parentId: string | null; shareWithPeers: boolean; users: { id: string }[] }
interface ModuleRow { module: string; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean; canImport: boolean; canExport: boolean; viewScope: string; editScope: string }
interface ProfileRow { id: string; name: string; description: string | null; isSystem: boolean; systemPermissions: string[]; modules: (ModuleRow & { id: string; tenantId: string; profileId: string })[]; fields: { module: string; field: string; access: string }[] }

const roleByPath = (roles: RoleRow[], path: string) => roles.find((r) => r.path === path)!;
const leadIds = async (u: TestUser) => ((await get(u, '/leads?limit=100').expect(200)).body.items as { id: string }[]).map((l) => l.id);
/** A profile as the editor sends it back. */
const body = (p: ProfileRow, change: Partial<Pick<ProfileRow, 'name' | 'systemPermissions'>> & { modules?: ModuleRow[]; fields?: ProfileRow['fields'] } = {}) => ({
  name: change.name ?? p.name,
  description: p.description,
  systemPermissions: change.systemPermissions ?? p.systemPermissions,
  modules: change.modules ?? p.modules.map(({ id: _i, tenantId: _t, profileId: _p, ...m }) => m),
  fields: change.fields ?? p.fields.map(({ module, field, access }) => ({ module, field, access })),
});

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
});
afterAll(async () => { await w.close(); });

describe('roles and hierarchy', () => {
  it('is for those who manage profiles', async () => {
    await get(exec, '/admin/access/roles').expect(403);
    await get(exec, '/admin/access/profiles').expect(403);
    const catalog = (await get(admin, '/admin/access/catalog').expect(200)).body;
    expect(catalog.systemPermissions.find((s: { key: string }) => s.key === 'profiles.manage')).toMatchObject({ label: 'Manage profiles and roles' });
    expect(catalog.modules.find((m: { module: string }) => m.module === 'LEAD').fields).toContainEqual(expect.objectContaining({ key: 'lastName', required: true }));
  });

  it('adds, renames and moves roles with their branch; refuses a loop; deletes with a transfer', async () => {
    let roles: RoleRow[] = (await get(admin, '/admin/access/roles').expect(200)).body;
    const sales = roleByPath(roles, 'ceo/sales');
    const finance = roleByPath(roles, 'ceo/finance');
    roles = (await post(admin, '/admin/access/roles', { name: 'North Zone', parentId: sales.id }).expect(201)).body;
    const north = roleByPath(roles, 'ceo/sales/north-zone');
    roles = (await post(admin, '/admin/access/roles', { name: 'North Reps', parentId: north.id }).expect(201)).body;
    expect(roleByPath(roles, 'ceo/sales/north-zone/north-reps')).toBeTruthy();
    await post(admin, '/admin/access/roles', { name: 'Orphan' }).expect(400);

    // Moving a role moves its branch; a role cannot report to one below it.
    roles = (await put(admin, `/admin/access/roles/${north.id}`, { name: 'North', parentId: finance.id }).expect(200)).body;
    expect(roles.find((r) => r.id === north.id)).toMatchObject({ name: 'North', path: 'ceo/finance/north-zone' });
    expect(roleByPath(roles, 'ceo/finance/north-zone/north-reps')).toBeTruthy();
    const reps = roleByPath(roles, 'ceo/finance/north-zone/north-reps');
    expect((await put(admin, `/admin/access/roles/${north.id}`, { name: 'North', parentId: reps.id }).expect(400)).body.message).toMatch(/below it/);
    await put(admin, `/admin/access/roles/${roleByPath(roles, 'ceo').id}`, { name: 'CEO', parentId: sales.id }).expect(400);

    // Deleting: its users need a new role; its sub-roles report to its parent.
    w.tenant.roles['ceo/finance/north-zone'] = north.id;
    const user = await w.user({ role: 'ceo/finance/north-zone', profile: 'Sales Executive' });
    expect((await del(admin, `/admin/access/roles/${north.id}`).expect(400)).body.message).toMatch(/Choose a role/);
    roles = (await del(admin, `/admin/access/roles/${north.id}?transferTo=${finance.id}`).expect(200)).body;
    expect(roles.find((r) => r.id === north.id)).toBeUndefined();
    expect(roles.find((r) => r.id === reps.id)).toMatchObject({ path: 'ceo/finance/north-reps', parentId: finance.id });
    expect(roleByPath(roles, 'ceo/finance').users.map((u) => u.id)).toContain(user.id);
    await del(admin, `/admin/access/roles/${roleByPath(roles, 'ceo').id}`).expect(400);
  });

  it('shows a manager the records of roles below, and of peers when the role shares with peers', async () => {
    const roles: RoleRow[] = (await get(admin, '/admin/access/roles').expect(200)).body;
    const [m1, m2] = await Promise.all([
      w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Manager One' }),
      w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Manager Two' }),
    ]);
    const byExec = (await post(exec, '/leads', { lastName: 'Exec lead' }).expect(201)).body.id;
    const byM2 = (await post(m2, '/leads', { lastName: 'Peer lead' }).expect(201)).body.id;

    // Below: yes. Peers: not yet. Above: never.
    expect(await leadIds(m1)).toContain(byExec);
    expect(await leadIds(m1)).not.toContain(byM2);
    expect(await leadIds(exec)).not.toContain(byM2);

    const sales = roleByPath(roles, 'ceo/sales');
    await put(admin, `/admin/access/roles/${sales.id}`, { name: sales.name, shareWithPeers: true }).expect(200);
    expect(await leadIds(m1)).toEqual(expect.arrayContaining([byExec, byM2]));
    expect(await leadIds(exec)).not.toContain(byM2);
    await put(admin, `/admin/access/roles/${sales.id}`, { name: sales.name, shareWithPeers: false }).expect(200);
    expect(await leadIds(m1)).not.toContain(byM2);
  });
});

describe('profiles', () => {
  it('copies a profile, then changes its rights, record scope and field access', async () => {
    const profiles: ProfileRow[] = (await get(admin, '/admin/access/profiles').expect(200)).body;
    const execProfile = profiles.find((p) => p.name === 'Sales Executive')!;
    const created = (await post(admin, '/admin/access/profiles', { name: 'Inside Sales', description: 'Calls every lead', cloneFrom: execProfile.id }).expect(201)).body;
    const inside: ProfileRow = created.profiles.find((p: ProfileRow) => p.id === created.id);
    expect(inside).toMatchObject({ isSystem: false, systemPermissions: execProfile.systemPermissions });
    expect(inside.modules).toHaveLength(execProfile.modules.length);
    await post(admin, '/admin/access/profiles', { name: 'inside sales', cloneFrom: execProfile.id }).expect(409);

    // Sees every lead, cannot see a lead's phone, cannot delete.
    const modules = body(inside).modules.map((m) => (m.module === 'LEAD' ? { ...m, viewScope: 'ALL', canDelete: false } : m));
    await put(admin, `/admin/access/profiles/${inside.id}`, body(inside, { modules, fields: [{ module: 'LEAD', field: 'phone', access: 'HIDDEN' }] })).expect(200);
    w.tenant.profiles['Inside Sales'] = inside.id;
    const caller = await w.user({ role: 'ceo/sales/exec', profile: 'Inside Sales' });
    const other = (await post(admin, '/leads', { lastName: 'Admin lead', phone: '+91 98200 00001' }).expect(201)).body.id;
    expect(await leadIds(caller)).toContain(other);
    expect((await get(caller, `/leads/${other}`).expect(200)).body.phone).toBeUndefined();
    const mine = (await post(caller, '/leads', { lastName: 'Mine' }).expect(201)).body.id;
    await del(caller, `/leads/${mine}`).expect(403);

    // Rules: rights need View; mandatory fields stay editable; edits only within what it sees.
    const noView = body(inside).modules.map((m) => (m.module === 'LEAD' ? { ...m, canView: false } : m));
    expect((await put(admin, `/admin/access/profiles/${inside.id}`, body(inside, { modules: noView })).expect(400)).body.message).toMatch(/View/);
    expect((await put(admin, `/admin/access/profiles/${inside.id}`, body(inside, { fields: [{ module: 'LEAD', field: 'lastName', access: 'READ' }] })).expect(400)).body.message).toMatch(/mandatory/);
    expect((await put(admin, `/admin/access/profiles/${inside.id}`, body(inside, { fields: [{ module: 'LEAD', field: 'nope', access: 'READ' }] })).expect(400)).body.message).toMatch(/Unknown field/);
    const wide = body(inside).modules.map((m) => (m.module === 'LEAD' ? { ...m, viewScope: 'OWN', editScope: 'TEAM' } : m));
    expect((await put(admin, `/admin/access/profiles/${inside.id}`, body(inside, { modules: wide })).expect(400)).body.message).toMatch(/only edit records it can see/);
  });

  it('keeps modules private or public per profile, while the product catalogue is always seen in full', async () => {
    const profiles: ProfileRow[] = (await get(admin, '/admin/access/profiles').expect(200)).body;
    const execProfile = profiles.find((p) => p.name === 'Sales Executive')!;
    const created = (await post(admin, '/admin/access/profiles', { name: 'Field Sales', cloneFrom: execProfile.id }).expect(201)).body;
    const field: ProfileRow = created.profiles.find((p: ProfileRow) => p.id === created.id);
    // Accounts public, leads private, and an attempt to make products private.
    const modules = body(field).modules.map((m) =>
      m.module === 'ACCOUNT' ? { ...m, viewScope: 'ALL' }
        : m.module === 'LEAD' ? { ...m, viewScope: 'OWN', editScope: 'OWN' }
          : m.module === 'PRODUCT' ? { ...m, canView: true, canCreate: true, canEdit: true, viewScope: 'OWN', editScope: 'OWN' }
            : m);
    const saved: ProfileRow[] = (await put(admin, `/admin/access/profiles/${field.id}`, body(field, { modules })).expect(200)).body;
    const product = saved.find((p) => p.id === field.id)!.modules.find((m) => m.module === 'PRODUCT')!;
    expect(product).toMatchObject({ viewScope: 'ALL', editScope: 'OWN' });
    expect((await get(admin, '/admin/access/catalog').expect(200)).body.modules.find((m: { module: string }) => m.module === 'PRODUCT').shared).toBe(true);

    w.tenant.profiles['Field Sales'] = field.id;
    const caller = await w.user({ role: 'ceo/sales/exec', profile: 'Field Sales' });
    const adminProduct = (await post(admin, '/products', { name: 'Catalogue item', unitPrice: '100', taxRate: '18' }).expect(201)).body.id;
    const adminAccount = (await post(admin, '/accounts', { name: 'Shared account' }).expect(201)).body.id;
    const adminLead = (await post(admin, '/leads', { lastName: 'Private lead' }).expect(201)).body.id;
    const ids = async (path: string) => ((await get(caller, `${path}?limit=200`).expect(200)).body.items as { id: string }[]).map((r) => r.id);
    expect(await ids('/products')).toContain(adminProduct);
    expect(await ids('/accounts')).toContain(adminAccount);
    expect(await ids('/leads')).not.toContain(adminLead);
    // Seeing the catalogue does not mean editing it: edits still follow the profile.
    await w.http().patch(api(`/products/${adminProduct}`)).set(bearer(caller)).send({ name: 'Renamed' }).expect((r) => expect([403, 404]).toContain(r.status));
  });

  it('keeps the Administrator profile, the starter profiles and your own access', async () => {
    const profiles: ProfileRow[] = (await get(admin, '/admin/access/profiles').expect(200)).body;
    const administrator = profiles.find((p) => p.name === 'Administrator')!;
    await put(admin, `/admin/access/profiles/${administrator.id}`, body(administrator, { systemPermissions: [] })).expect(403);
    await del(admin, `/admin/access/profiles/${profiles.find((p) => p.name === 'Read Only')!.id}`).expect(403);

    // A profile manager cannot take profile management away from their own profile.
    const copy = (await post(admin, '/admin/access/profiles', { name: 'Security Admin', cloneFrom: administrator.id }).expect(201)).body;
    w.tenant.profiles['Security Admin'] = copy.id;
    const sec = await w.user({ role: 'ceo', profile: 'Security Admin' });
    const row: ProfileRow = copy.profiles.find((p: ProfileRow) => p.id === copy.id);
    expect((await put(sec, `/admin/access/profiles/${copy.id}`, body(row, { systemPermissions: ['audit.view'] })).expect(400)).body.message).toMatch(/lose access/);

    // Deleting a profile you added: its users move to another one.
    const inside = profiles.find((p) => p.name === 'Inside Sales')!;
    const execProfile = profiles.find((p) => p.name === 'Sales Executive')!;
    expect((await del(admin, `/admin/access/profiles/${inside.id}`).expect(400)).body.message).toMatch(/Choose a profile/);
    await del(admin, `/admin/access/profiles/${inside.id}?transferTo=not-an-id`).expect(400);
    const after: ProfileRow[] = (await del(admin, `/admin/access/profiles/${inside.id}?transferTo=${execProfile.id}`).expect(200)).body;
    expect(after.find((p) => p.id === inside.id)).toBeUndefined();
  });
});
