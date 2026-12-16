import { PrismaClient } from '@prisma/client';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let owner: TestUser, manager: TestUser, admin: TestUser;
beforeAll(async () => {
  w = await createWorld();
  [owner, manager, admin] = await Promise.all([
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Ravi Kumar' }),
    w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Meera Shah' }),
    w.user({ role: 'ceo', profile: 'Administrator' }),
  ]);
});
afterAll(async () => { await w.close(); });

describe('timeline', () => {
  it('shows each field change with user, time, old and new value', async () => {
    const before = Date.now();
    const acc = await w.http().post('/api/v1/accounts').set(bearer(owner)).send({ name: 'Old Name', phone: '111' }).expect(201);
    await w.http().patch(`/api/v1/accounts/${acc.body.id}`).set(bearer(owner)).send({ name: 'New Name', phone: '222' }).expect(200);
    await w.http().patch(`/api/v1/accounts/${acc.body.id}`).set(bearer(manager)).send({ creditLimit: '250000.00' }).expect(200);

    const t = await w.http().get(`/api/v1/accounts/${acc.body.id}/timeline`).set(bearer(manager)).expect(200);
    const [credit, update, create] = t.body.items;
    expect(create).toMatchObject({ action: 'CREATE', actor: { id: owner.id, name: 'Ravi Kumar' }, actorType: 'USER' });
    expect(create.changes.name).toEqual({ old: null, new: 'Old Name' });
    expect(update).toMatchObject({ action: 'UPDATE', actor: { name: 'Ravi Kumar' } });
    expect(update.changes).toEqual({ name: { old: 'Old Name', new: 'New Name' }, phone: { old: '111', new: '222' } });
    expect(new Date(update.at).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(credit).toMatchObject({ action: 'UPDATE', actor: { name: 'Meera Shah' }, changes: { creditLimit: { old: null, new: 250000 } } });

    // The executive cannot see creditLimit, so the diff hides it from them too.
    const mine = await w.http().get(`/api/v1/accounts/${acc.body.id}/timeline`).set(bearer(owner)).expect(200);
    expect(mine.body.items[0].changes).toEqual({});

    const updatesOnly = await w.http().get(`/api/v1/accounts/${acc.body.id}/timeline?action=CREATE`).set(bearer(manager)).expect(200);
    expect(updatesOnly.body.items).toHaveLength(1);
  });

  it('records soft delete as DELETE, with the request id', async () => {
    const acc = await w.http().post('/api/v1/accounts').set(bearer(owner)).send({ name: 'To delete' }).expect(201);
    await w.http().delete(`/api/v1/accounts/${acc.body.id}`).set(bearer(owner)).set('X-Request-Id', 'req-delete-test-1').expect(204);
    const rows = await w.db.tx((tx) => tx.auditEvent.findMany({ where: { recordId: acc.body.id }, orderBy: { createdAt: 'asc' } }), { tenantId: w.tenant.tenantId });
    expect(rows.map((r) => r.action)).toEqual(['CREATE', 'DELETE']);
    expect(rows[1]!.requestId).toBe('req-delete-test-1');
  });

  it('masks secret fields', async () => {
    await w.http().post('/api/v1/auth/2fa/setup').set(bearer(owner)).expect(201);
    const rows = await w.db.tx((tx) => tx.auditEvent.findMany({ where: { module: 'USER', recordId: owner.id, action: 'UPDATE' } }), { tenantId: w.tenant.tenantId });
    const totpChange = rows.find((r) => (r.changes as Record<string, unknown>).totpSecretEnc);
    expect((totpChange!.changes as Record<string, unknown>).totpSecretEnc).toEqual({ old: null, new: '***' });
  });

  it('tenant-wide audit log needs audit.view', async () => {
    await w.http().get('/api/v1/audit?module=ACCOUNT').set(bearer(owner)).expect(403);
    const r = await w.http().get('/api/v1/audit?module=ACCOUNT&limit=5').set(bearer(admin)).expect(200);
    expect(r.body.items.length).toBeGreaterThan(0);
  });
});

describe('append-only audit', () => {
  it('the app role cannot update or delete audit rows', async () => {
    await expect(
      w.db.tx((tx) => tx.$executeRaw`UPDATE "AuditEvent" SET action = 'X'`, { tenantId: w.tenant.tenantId }),
    ).rejects.toThrow(/permission denied/);
    await expect(
      w.db.tx((tx) => tx.$executeRaw`DELETE FROM "AuditEvent"`, { tenantId: w.tenant.tenantId }),
    ).rejects.toThrow(/permission denied/);
  });

  it('even the owner role is stopped by the trigger', async () => {
    const owner = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL } } });
    try {
      await expect(owner.$executeRaw`UPDATE "AuditEvent" SET action = 'X'`).rejects.toThrow(/append-only/);
    } finally {
      await owner.$disconnect();
    }
  });
});

describe('row-level security', () => {
  it('a tenant never sees another tenant’s rows, even by id', async () => {
    const acc = await w.http().post('/api/v1/accounts').set(bearer(admin)).send({ name: 'Tenant A secret' }).expect(201);
    const other = await w.db.client.tenant.create({ data: { slug: `other-${Date.now()}`, name: 'Other' } });
    const seen = await w.db.tx((tx) => tx.account.findMany({ where: { id: acc.body.id } }), { tenantId: other.id });
    expect(seen).toEqual([]);
  });

  it('a write for another tenant is refused', async () => {
    const other = await w.db.client.tenant.create({ data: { slug: `other2-${Date.now()}`, name: 'Other' } });
    await expect(
      w.db.tx((tx) => tx.account.create({ data: { tenantId: other.id, name: 'Smuggled', ownerId: owner.id } }), { tenantId: w.tenant.tenantId }),
    ).rejects.toThrow(/row-level security/);
  });

  it('with no tenant set, nothing is visible', async () => {
    expect(await w.db.client.account.count()).toBe(0);
    expect(await w.db.client.user.count()).toBe(0);
  });
});
