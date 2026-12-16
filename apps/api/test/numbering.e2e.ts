import { randomUUID } from 'node:crypto';
import { AccessService } from '../src/core/access/access.service';
import { NumberingService } from '../src/core/numbering/numbering.service';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let entityId: string;
let numbering: NumberingService;

beforeAll(async () => {
  w = await createWorld();
  numbering = w.app.get(NumberingService);
  admin = await w.user({ role: 'ceo', profile: 'Administrator' });
  const res = await w.http().post('/api/v1/admin/issuing-entities').set(bearer(admin)).send({
    code: 'MH', legalName: 'Acme Maharashtra Pvt Ltd', gstin: '27aapfu0939f1zv', addressLine1: '1 MG Road', city: 'Mumbai', pincode: '400001',
  }).expect(201);
  entityId = res.body.id;
  expect(res.body).toMatchObject({ gstin: '27AAPFU0939F1ZV', stateCode: '27', pan: 'AAPFU0939F' });
});
afterAll(async () => { await w.close(); });

const issue = (date = '2026-12-16') =>
  w.as(admin, 'Administrator', 'ceo', () =>
    w.db.tx(() => numbering.allocate({ entityId, docType: 'INVOICE', documentDate: date, recordId: randomUUID() })),
  );

describe('gapless numbering', () => {
  it('stays gapless and unique under 50 parallel issues', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => issue()));
    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(results.map((r) => r.number)).size).toBe(50);
    expect(results.find((r) => r.seq === 1)!.number).toBe('INVMH/2627/00001');
    expect(results.find((r) => r.seq === 50)!.number).toBe('INVMH/2627/00050');
  }, 60_000);

  it('a failed issue does not use up a number', async () => {
    await expect(
      w.as(admin, 'Administrator', 'ceo', () =>
        w.db.tx(async () => {
          await numbering.allocate({ entityId, docType: 'INVOICE', documentDate: '2026-12-16', recordId: randomUUID() });
          throw new Error('PDF rendering failed');
        }),
      ),
    ).rejects.toThrow('PDF rendering failed');
    expect((await issue()).number).toBe('INVMH/2627/00051');
  });

  it('starts a new series in a new financial year', async () => {
    expect((await issue('2027-04-01')).number).toBe('INVMH/2728/00001');
    expect((await issue('2027-03-31')).number).toBe('INVMH/2627/00052');
  });

  it('allocated numbers cannot be changed or deleted', async () => {
    await expect(
      w.db.tx((tx) => tx.$executeRaw`DELETE FROM "DocumentNumber"`, { tenantId: w.tenant.tenantId }),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('series formats', () => {
  it('refuses a format longer than 16 characters', async () => {
    const r = await w.http().put('/api/v1/admin/document-series').set(bearer(admin))
      .send({ entityId, docType: 'CREDIT_NOTE', fyStartYear: 2026, format: 'CN/{ENTITY}/{FY}/{SEQ:4}' }).expect(422);
    expect(r.body.code).toBe('INVALID_SERIES_FORMAT');
  });

  it('accepts a valid format, and locks it once a number is issued', async () => {
    await w.http().put('/api/v1/admin/document-series').set(bearer(admin))
      .send({ entityId, docType: 'CREDIT_NOTE', fyStartYear: 2026, format: 'CRN{ENTITY}{FYC}{SEQ:5}' }).expect(200);
    const n = await w.as(admin, 'Administrator', 'ceo', () =>
      w.db.tx(() => numbering.allocate({ entityId, docType: 'CREDIT_NOTE', documentDate: '2026-12-16', recordId: randomUUID() })));
    expect(n.number).toBe('CRNMH262700001');
    const r = await w.http().put('/api/v1/admin/document-series').set(bearer(admin))
      .send({ entityId, docType: 'INVOICE', fyStartYear: 2026, format: 'X{SEQ:5}' }).expect(409);
    expect(r.body.code).toBe('SERIES_IN_USE');
  });

  it('refuses an entity code that would push numbers past 16 characters', async () => {
    const r = await w.http().post('/api/v1/admin/issuing-entities').set(bearer(admin)).send({
      code: 'MAHA', legalName: 'X', gstin: '27AAACR5055K1Z7', addressLine1: 'x', city: 'x', pincode: '400001',
    }).expect(422);
    expect(r.body.code).toBe('INVALID_SERIES_FORMAT');
  });
});

describe('issuing entity grants', () => {
  it('a user may issue only from entities granted to them', async () => {
    const rep = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
    const access = w.app.get(AccessService);
    const check = () => w.as(rep, 'Sales Executive', 'ceo/sales/exec', () => access.assertEntityGranted(entityId));
    await expect(check()).rejects.toMatchObject({ code: 'ENTITY_NOT_GRANTED' });
    await w.http().put(`/api/v1/admin/issuing-entities/${entityId}/users`).set(bearer(admin)).send({ userIds: [rep.id] }).expect(200);
    await expect(check()).resolves.toBeUndefined();
  });

  it('entity admin needs settings.manage', async () => {
    const rep = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
    await w.http().get('/api/v1/admin/issuing-entities').set(bearer(rep)).expect(403);
  });
});
