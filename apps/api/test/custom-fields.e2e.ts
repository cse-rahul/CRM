import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser, manager: TestUser, rep: TestUser;

const defineField = (body: Record<string, unknown>) =>
  w.http().post('/api/v1/admin/custom-fields').set(bearer(admin)).send({ module: 'ACCOUNT', ...body });
const createAccount = (u: TestUser, body: Record<string, unknown>) => w.http().post('/api/v1/accounts').set(bearer(u)).send(body);

beforeAll(async () => {
  w = await createWorld();
  [admin, manager, rep] = await Promise.all([
    w.user({ role: 'ceo', profile: 'Administrator' }),
    w.user({ role: 'ceo/sales', profile: 'Sales Manager' }),
    w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' }),
  ]);
  const fields = [
    { apiName: 'region', label: 'Region', type: 'PICKLIST', options: { values: ['North', 'South', 'East', 'West'] } },
    { apiName: 'products', label: 'Products', type: 'MULTI_PICKLIST', options: { values: ['M365', 'AWS', 'Dell'] } },
    { apiName: 'seats', label: 'Seats', type: 'NUMBER' },
    { apiName: 'seat_price', label: 'Seat price', type: 'CURRENCY' },
    { apiName: 'discount_pct', label: 'Discount %', type: 'DECIMAL', options: { scale: 1 } },
    { apiName: 'renewal_on', label: 'Renewal on', type: 'DATE' },
    { apiName: 'strategic', label: 'Strategic', type: 'BOOLEAN' },
    { apiName: 'tally_code', label: 'Tally code', type: 'TEXT', unique: true, options: { maxLength: 10 } },
    { apiName: 'billing_email', label: 'Billing email', type: 'EMAIL' },
    { apiName: 'parent_account', label: 'Parent account', type: 'LOOKUP', options: { targetModule: 'ACCOUNT' } },
    { apiName: 'annual_value', label: 'Annual value', type: 'FORMULA', options: { expression: 'seats * seat_price * (100 - discount_pct) / 100', scale: 2 } },
    { apiName: 'internal_rating', label: 'Internal rating', type: 'TEXT' },
  ];
  for (const f of fields) await defineField(f).expect(201);
  // Executives cannot see the internal rating.
  await w.db.tx((tx) => tx.profileFieldPermission.create({
    data: { tenantId: w.tenant.tenantId, profileId: w.tenant.profiles['Sales Executive']!, module: 'ACCOUNT', field: 'customFields.internal_rating', access: 'HIDDEN' },
  }), { tenantId: w.tenant.tenantId });
});
afterAll(async () => { await w.close(); });

describe('definitions', () => {
  it('need settings.manage', async () => {
    await w.http().post('/api/v1/admin/custom-fields').set(bearer(manager)).send({ module: 'ACCOUNT', apiName: 'x1', label: 'X', type: 'TEXT' }).expect(403);
  });

  it('refuse bad names, options and formulas', async () => {
    expect((await defineField({ apiName: 'gstin', label: 'G', type: 'TEXT' }).expect(422)).body.code).toBe('RESERVED_NAME');
    expect((await defineField({ apiName: 'region', label: 'R', type: 'TEXT' }).expect(409)).body.code).toBe('DUPLICATE');
    await defineField({ apiName: 'Bad-Name', label: 'B', type: 'TEXT' }).expect(400);
    expect((await defineField({ apiName: 'tier', label: 'T', type: 'PICKLIST', options: {} }).expect(422)).body.code).toBe('INVALID_OPTIONS');
    expect((await defineField({ apiName: 'tier', label: 'T', type: 'PICKLIST', options: { values: ['A', 'A'] } }).expect(422)).body.code).toBe('INVALID_OPTIONS');
    expect((await defineField({ apiName: 'f1', label: 'F', type: 'FORMULA', options: { expression: 'seats *' } }).expect(422)).body.code).toBe('INVALID_FORMULA');
    expect((await defineField({ apiName: 'f2', label: 'F', type: 'FORMULA', options: { expression: 'region * 2' } }).expect(422)).body.code).toBe('INVALID_FORMULA');
    expect((await defineField({ apiName: 'u1', label: 'U', type: 'DATE', unique: true }).expect(422)).body.code).toBe('INVALID_FIELD');
    expect((await w.http().post('/api/v1/admin/custom-fields').set(bearer(admin)).send({ module: 'CAMPAIGN', apiName: 'xx', label: 'X', type: 'TEXT' }).expect(422)).body.code)
      .toBe('MODULE_NOT_CUSTOMISABLE');
  });

  it('lists definitions for forms, without fields the user cannot see', async () => {
    const asRep = await w.http().get('/api/v1/custom-fields?module=ACCOUNT').set(bearer(rep)).expect(200);
    const names = asRep.body.map((d: { apiName: string }) => d.apiName);
    expect(names).toContain('region');
    expect(names).not.toContain('internal_rating');
    expect(asRep.body.find((d: { apiName: string }) => d.apiName === 'annual_value').readOnly).toBe(true);
    const asManager = await w.http().get('/api/v1/custom-fields?module=ACCOUNT').set(bearer(manager)).expect(200);
    expect(asManager.body.map((d: { apiName: string }) => d.apiName)).toContain('internal_rating');
  });
});

describe('values', () => {
  it('store, format and calculate', async () => {
    const parent = await createAccount(admin, { name: 'Parent Group' }).expect(201);
    const res = await createAccount(manager, {
      name: 'Values Ltd',
      customFields: {
        region: 'North', products: ['M365', 'AWS', 'M365'], seats: '25', seat_price: '1200.00', discount_pct: '10.5',
        renewal_on: '2027-03-31', strategic: true, tally_code: 'VAL001', billing_email: 'Accounts@Values.in',
        parent_account: parent.body.id, internal_rating: 'A+',
      },
    }).expect(201);
    expect(res.body.customFields).toEqual({
      region: 'North', products: ['M365', 'AWS'], seats: 25, seat_price: '1200.00', discount_pct: '10.5',
      renewal_on: '2027-03-31', strategic: true, tally_code: 'VAL001', billing_email: 'accounts@values.in',
      parent_account: parent.body.id, internal_rating: 'A+',
      annual_value: '26850.00', // 25 × 1200 × 89.5%
    });
  });

  it('report every invalid value at once', async () => {
    const r = await createAccount(manager, {
      name: 'Bad Values',
      customFields: {
        region: 'Central', products: ['Oracle'], seats: '2.5', seat_price: '10.123', renewal_on: '2027-02-30',
        strategic: 'yes', tally_code: 'TOO-LONG-CODE', billing_email: 'nope', parent_account: '00000000-0000-4000-8000-000000000000',
        annual_value: '1', unknown_field: 'x',
      },
    }).expect(400);
    expect(r.body.code).toBe('CUSTOM_FIELD_INVALID');
    expect(r.body.details.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'annual_value', 'billing_email', 'parent_account', 'products', 'region', 'renewal_on', 'seat_price', 'seats', 'strategic', 'tally_code', 'unknown_field',
    ]);
  });

  it('enforce unique values', async () => {
    await createAccount(manager, { name: 'U1', customFields: { tally_code: 'UNQ1' } }).expect(201);
    const dup = await createAccount(manager, { name: 'U2', customFields: { tally_code: 'UNQ1' } }).expect(400);
    expect(dup.body.details.errors[0]).toMatchObject({ field: 'tally_code' });
  });

  it('take web addresses with or without https://', async () => {
    await defineField({ apiName: 'portal', label: 'Customer portal', type: 'URL' }).expect(201);
    const ok = await createAccount(manager, { name: 'Portal Co', customFields: { portal: 'portal.example.in/login' } }).expect(201);
    expect(ok.body.customFields.portal).toBe('https://portal.example.in/login');
    const bad = await createAccount(manager, { name: 'Portal Two', customFields: { portal: 'just words' } }).expect(400);
    expect(bad.body.details.errors).toEqual([{ field: 'portal', message: 'Enter a web address like www.example.com' }]);
  });

  it('filter dates by relative ranges', async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    await createAccount(manager, { name: 'Renews today', customFields: { renewal_on: today } }).expect(201);
    const q = (c: object) => w.http().get(`/api/v1/accounts?filter=${encodeURIComponent(JSON.stringify([c]))}`).set(bearer(manager)).expect(200);
    const names = (r: { body: { items: { name: string }[] } }) => r.body.items.map((a) => a.name);
    expect(names(await q({ field: 'customFields.renewal_on', op: 'period', value: 'today' }))).toEqual(['Renews today']);
    expect(names(await q({ field: 'customFields.renewal_on', op: 'lte', value: today }))).toContain('Renews today');
    expect(names(await q({ field: 'customFields.renewal_on', op: 'period', value: 'yesterday' }))).toEqual([]);
  });

  it('merge on update; null removes a value', async () => {
    const a = await createAccount(manager, { name: 'Merge Ltd', customFields: { region: 'South', seats: 3 } }).expect(201);
    const u = await w.http().patch(`/api/v1/accounts/${a.body.id}`).set(bearer(manager)).send({ customFields: { seats: 4, region: null } }).expect(200);
    expect(u.body.customFields).toMatchObject({ seats: 4 });
    expect(u.body.customFields).not.toHaveProperty('region');
    // Updating another field leaves custom values alone.
    const v = await w.http().patch(`/api/v1/accounts/${a.body.id}`).set(bearer(manager)).send({ industry: 'Retail' }).expect(200);
    expect(v.body.customFields.seats).toBe(4);
  });

  it('enforce required fields on create and update', async () => {
    const def = await defineField({ apiName: 'segment', label: 'Segment', type: 'TEXT', required: true }).expect(201);
    try {
      const r = await createAccount(manager, { name: 'No segment' }).expect(400);
      expect(r.body.details.errors).toEqual([{ field: 'segment', message: 'Segment is required' }]);
      const a = await createAccount(manager, { name: 'Has segment', customFields: { segment: 'SMB' } }).expect(201);
      await w.http().patch(`/api/v1/accounts/${a.body.id}`).set(bearer(manager)).send({ customFields: { segment: null } }).expect(400);
    } finally {
      await w.http().delete(`/api/v1/admin/custom-fields/${def.body.id}`).set(bearer(admin)).expect(204);
    }
  });
});

describe('field permissions on custom fields', () => {
  let id: string;
  beforeAll(async () => {
    const a = await createAccount(rep, { name: 'Rep Account', customFields: { region: 'East' } }).expect(201);
    id = a.body.id;
    await w.http().patch(`/api/v1/accounts/${id}`).set(bearer(admin)).send({ customFields: { internal_rating: 'B' } }).expect(200);
  });

  it('hide the value from responses and the timeline', async () => {
    const asRep = await w.http().get(`/api/v1/accounts/${id}`).set(bearer(rep)).expect(200);
    expect(asRep.body.customFields).toEqual({ region: 'East', annual_value: null }); // formula shown, empty: its inputs are not set
    const asAdmin = await w.http().get(`/api/v1/accounts/${id}`).set(bearer(admin)).expect(200);
    expect(asAdmin.body.customFields.internal_rating).toBe('B');
    const t = await w.http().get(`/api/v1/accounts/${id}/timeline`).set(bearer(rep)).expect(200);
    expect(JSON.stringify(t.body)).not.toContain('internal_rating');
  });

  it('refuse writes and filters on the hidden field', async () => {
    const r = await w.http().patch(`/api/v1/accounts/${id}`).set(bearer(rep)).send({ customFields: { internal_rating: 'A' } }).expect(400);
    expect(r.body).toMatchObject({ code: 'FIELD_READ_ONLY', details: { fields: ['customFields.internal_rating'] } });
    const f = encodeURIComponent(JSON.stringify([{ field: 'customFields.internal_rating', op: 'eq', value: 'B' }]));
    expect((await w.http().get(`/api/v1/accounts?filter=${f}`).set(bearer(rep)).expect(400)).body.code).toBe('FIELD_NOT_FILTERABLE');
  });

  it('hide formulas that use a hidden field', async () => {
    await w.db.tx((tx) => tx.profileFieldPermission.create({
      data: { tenantId: w.tenant.tenantId, profileId: w.tenant.profiles['Sales Executive']!, module: 'ACCOUNT', field: 'customFields.seat_price', access: 'HIDDEN' },
    }), { tenantId: w.tenant.tenantId });
    const a = await createAccount(admin, { name: 'Formula hide', ownerId: rep.id, customFields: { seats: 2, seat_price: '100.00', discount_pct: '0' } }).expect(201);
    const asRep = await w.http().get(`/api/v1/accounts/${a.body.id}`).set(bearer(rep)).expect(200);
    expect(asRep.body.customFields).not.toHaveProperty('seat_price');
    expect(asRep.body.customFields).not.toHaveProperty('annual_value');
    expect((await w.http().get(`/api/v1/accounts/${a.body.id}`).set(bearer(admin)).expect(200)).body.customFields.annual_value).toBe('200.00');
  });
});

describe('list filters', () => {
  beforeAll(async () => {
    for (const [name, cf] of [
      ['Filter North 10', { region: 'North', seats: 10, products: ['Dell'], strategic: true }],
      ['Filter North 50', { region: 'North', seats: 50, products: ['AWS', 'Dell'] }],
      ['Filter West 30', { region: 'West', seats: 30, products: ['M365'] }],
    ] as const) {
      await createAccount(admin, { name, industry: 'Manufacturing', customFields: cf }).expect(201);
    }
  });
  const names = async (filter: unknown[]) => {
    const f = encodeURIComponent(JSON.stringify([{ field: 'name', op: 'startsWith', value: 'filter ' }, ...filter]));
    const r = await w.http().get(`/api/v1/accounts?sort=name&filter=${f}`).set(bearer(admin)).expect(200);
    return r.body.items.map((a: { name: string }) => a.name);
  };

  it('filter on custom and standard fields', async () => {
    expect(await names([{ field: 'customFields.region', op: 'eq', value: 'North' }])).toEqual(['Filter North 10', 'Filter North 50']);
    expect(await names([{ field: 'customFields.seats', op: 'gte', value: '30' }])).toEqual(['Filter North 50', 'Filter West 30']);
    expect(await names([{ field: 'customFields.products', op: 'includes', value: 'Dell' }])).toEqual(['Filter North 10', 'Filter North 50']);
    expect(await names([{ field: 'customFields.region', op: 'in', value: ['West', 'South'] }])).toEqual(['Filter West 30']);
    expect(await names([{ field: 'customFields.strategic', op: 'eq', value: true }])).toEqual(['Filter North 10']);
    expect(await names([{ field: 'industry', op: 'eq', value: 'manufacturing' }, { field: 'customFields.seats', op: 'lt', value: 40 }]))
      .toEqual(['Filter North 10', 'Filter West 30']);
    expect(await names([{ field: 'gstin', op: 'isEmpty' }])).toHaveLength(3);
  });

  it('refuse unknown fields, wrong ops and bad JSON', async () => {
    const get = (f: string) => w.http().get(`/api/v1/accounts?filter=${encodeURIComponent(f)}`).set(bearer(admin));
    expect((await get(JSON.stringify([{ field: 'nope', op: 'eq', value: 1 }])).expect(400)).body.code).toBe('INVALID_FILTER');
    expect((await get(JSON.stringify([{ field: 'customFields.seats', op: 'contains', value: '1' }])).expect(400)).body.code).toBe('INVALID_FILTER');
    expect((await get(JSON.stringify([{ field: 'customFields.seats', op: 'gt', value: 'abc' }])).expect(400)).body.code).toBe('INVALID_FILTER');
    expect((await get('not json').expect(400)).body.code).toBe('VALIDATION_FAILED');
  });
});

describe('archive', () => {
  it('hides the field and its values, refuses writes, and keeps the data', async () => {
    const def = await defineField({ apiName: 'old_code', label: 'Old code', type: 'TEXT' }).expect(201);
    const a = await createAccount(admin, { name: 'Archive Ltd', customFields: { old_code: 'OC1' } }).expect(201);
    await w.http().delete(`/api/v1/admin/custom-fields/${def.body.id}`).set(bearer(admin)).expect(204);
    const got = await w.http().get(`/api/v1/accounts/${a.body.id}`).set(bearer(admin)).expect(200);
    expect(got.body.customFields).not.toHaveProperty('old_code');
    await w.http().patch(`/api/v1/accounts/${a.body.id}`).set(bearer(admin)).send({ customFields: { old_code: 'X' } }).expect(400);
    const raw = await w.db.tx((tx) => tx.account.findUniqueOrThrow({ where: { id: a.body.id } }), { tenantId: w.tenant.tenantId });
    expect((raw.customFields as Record<string, unknown>).old_code).toBe('OC1');
    expect((await defineField({ apiName: 'old_code', label: 'Again', type: 'TEXT' }).expect(409)).body.code).toBe('DUPLICATE');
  });

  it('refuses to archive a field a formula uses', async () => {
    const defs = await w.http().get('/api/v1/admin/custom-fields?module=ACCOUNT').set(bearer(admin)).expect(200);
    const seats = defs.body.find((d: { apiName: string }) => d.apiName === 'seats');
    expect((await w.http().delete(`/api/v1/admin/custom-fields/${seats.id}`).set(bearer(admin)).expect(409)).body.code).toBe('FIELD_IN_USE');
  });

  it('records definition changes in the audit log', async () => {
    const r = await w.http().get('/api/v1/audit?module=CUSTOM_FIELD').set(bearer(admin)).expect(200);
    expect(r.body.items.length).toBeGreaterThan(5);
  });
});
