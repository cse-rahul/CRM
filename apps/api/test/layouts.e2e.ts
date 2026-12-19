import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);

interface EditorField { key: string; label: string; unique: boolean; canBeUnique: boolean }
interface Editor { sections: { name: string; fields: EditorField[] }[] }
const keysOf = (e: Editor) => e.sections.map((s) => ({ name: s.name, fields: s.fields.map((f) => f.key) }));

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  await post(admin, '/admin/custom-fields', { module: 'ACCOUNT', apiName: 'erp_code', label: 'ERP code', type: 'TEXT' }).expect(201);
});
afterAll(async () => { await w.close(); });

describe('module layouts', () => {
  it('is for administrators only', async () => {
    await get(exec, '/admin/layouts/ACCOUNT').expect(403);
    await put(exec, '/admin/layouts/ACCOUNT', { sections: [{ name: 'X', fields: [] }] }).expect(403);
  });

  it('starts from the default sections, with custom fields in Additional information', async () => {
    const e: Editor = (await get(admin, '/admin/layouts/account').expect(200)).body;
    expect(e.sections.map((s) => s.name)).not.toContain('System');
    expect(e.sections.at(-1)).toMatchObject({ name: 'Additional information', fields: [{ key: 'customFields.erp_code', label: 'ERP code' }] });
    expect(e.sections.flatMap((s) => s.fields).find((f) => f.key === 'phone')).toMatchObject({ canBeUnique: true, unique: false });
  });

  it('moves fields into a new first section, renames them and marks one unique; forms and lists follow', async () => {
    const before: Editor = (await get(admin, '/admin/layouts/ACCOUNT').expect(200)).body;
    const moved = ['name', 'customFields.erp_code', 'phone'];
    const sections = [
      { name: 'Key details', columns: [['name', 'phone'], ['customFields.erp_code']] },
      ...keysOf(before).map((s) => ({ ...s, fields: s.fields.filter((k) => !moved.includes(k)) })),
    ];
    const saved: Editor = (await put(admin, '/admin/layouts/ACCOUNT', {
      sections, labels: { phone: 'Office phone', 'customFields.erp_code': 'Tally code' }, unique: ['phone'],
    }).expect(200)).body;
    expect(saved.sections[0]).toMatchObject({
      name: 'Key details',
      columns: [[{ key: 'name' }, { key: 'phone', label: 'Office phone', unique: true }], [{ key: 'customFields.erp_code', label: 'Tally code' }]],
    });

    const meta = (await get(exec, '/meta/modules/ACCOUNT').expect(200)).body;
    expect(meta.sections[0]).toBe('Key details');
    expect(meta.fields.slice(0, 2).map((f: { name: string }) => f.name)).toEqual(['name', 'phone']);
    expect(meta.fields.find((f: { name: string }) => f.name === 'phone')).toMatchObject({ label: 'Office phone', section: 'Key details', unique: true, column: 0 });
    expect(meta.customFields[0]).toMatchObject({ apiName: 'erp_code', label: 'Tally code', section: 'Key details', column: 1 });

    // A plain list of fields is split into two columns, left, right, left…
    const split: Editor & { sections: { columns: { key: string }[][] }[] } = (await put(admin, '/admin/layouts/ACCOUNT', {
      sections: [{ name: 'Key details', fields: moved }, ...sections.slice(1)], labels: { phone: 'Office phone', 'customFields.erp_code': 'Tally code' }, unique: ['phone'],
    }).expect(200)).body;
    expect(split.sections[0]!.columns.map((c) => c.map((f) => f.key))).toEqual([['name', 'phone'], ['customFields.erp_code']]);
  });

  it('refuses a second record with the same unique value, ignoring case and spaces', async () => {
    await post(exec, '/accounts', { name: 'First', phone: '+91 22 4000 1000' }).expect(201);
    const dupe = await post(exec, '/accounts', { name: 'Second', phone: ' +91 22 4000 1000 ' }).expect(400);
    expect(dupe.body).toMatchObject({ code: 'DUPLICATE_VALUE', details: [{ path: 'phone', message: 'Another record already has this Office phone' }] });
    const other = (await post(exec, '/accounts', { name: 'Third', phone: '+91 22 4000 2000' }).expect(201)).body;
    await w.http().patch(api(`/accounts/${other.id}`)).set(bearer(exec)).send({ phone: '+91 22 4000 1000' }).expect(400);
    await w.http().patch(api(`/accounts/${other.id}`)).set(bearer(exec)).send({ phone: '+91 22 4000 2000', name: 'Third Ltd' }).expect(200);
  });

  it('will not make a field unique while records share a value', async () => {
    await post(admin, '/accounts', { name: 'Twin A', website: 'https://twin.example' }).expect(201);
    await post(admin, '/accounts', { name: 'Twin B', website: 'https://TWIN.example' }).expect(201);
    const e: Editor = (await get(admin, '/admin/layouts/ACCOUNT').expect(200)).body;
    const r = await put(admin, '/admin/layouts/ACCOUNT', { sections: keysOf(e), labels: {}, unique: ['phone', 'website'] }).expect(409);
    expect(r.body).toMatchObject({ code: 'DUPLICATES_EXIST', details: { field: 'website', values: ['https://twin.example'] } });
  });

  it('makes fields mandatory and takes fields off the layout', async () => {
    const e: Editor & { unused: EditorField[] } = (await get(admin, '/admin/layouts/ACCOUNT').expect(200)).body;
    const sections = keysOf(e).map((x) => ({ ...x, fields: x.fields.filter((k) => k !== 'description') }));
    const r = (await put(admin, '/admin/layouts/ACCOUNT', {
      sections, labels: { phone: 'Office phone' }, unique: ['phone'], required: ['industry', 'customFields.erp_code'], unused: ['description'],
    }).expect(200)).body;
    expect(r.unused.map((f: EditorField) => f.key)).toEqual(['description']);

    const meta = (await get(exec, '/meta/modules/ACCOUNT').expect(200)).body;
    expect(meta.fields.find((f: { name: string }) => f.name === 'industry')).toMatchObject({ required: true });
    expect(meta.fields.find((f: { name: string }) => f.name === 'description')).toMatchObject({ section: '' });
    expect(meta.customFields[0]).toMatchObject({ apiName: 'erp_code', required: true });

    // A new record must fill them; an edit may not clear them.
    const missing = await post(exec, '/accounts', { name: 'No industry', customFields: { erp_code: 'E1' } }).expect(400);
    expect(missing.body.details).toEqual([{ path: 'industry', message: 'Industry is required' }]);
    const ok = (await post(exec, '/accounts', { name: 'Has industry', industry: 'Retail', customFields: { erp_code: 'E2' } }).expect(201)).body;
    await w.http().patch(api(`/accounts/${ok.id}`)).set(bearer(exec)).send({ name: 'Renamed' }).expect(200);
    expect((await w.http().patch(api(`/accounts/${ok.id}`)).set(bearer(exec)).send({ industry: '' }).expect(400)).body.details[0].path).toBe('industry');

    // The record's name cannot come off the layout, and a mandatory field must stay on it.
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections, unused: ['description', 'name'] }).expect(400)).body.details[0].message).toMatch(/system field/);
    // System fields (GST, links to other records) stay on the layout too.
    expect(e.sections.flatMap((x) => x.fields).find((f) => f.key === 'gstin')).toMatchObject({ system: true, removable: false });
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections, unused: ['gstin'] }).expect(400)).body.details[0].message).toMatch(/system field/);
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections, unused: ['description'], required: ['description'] }).expect(400)).body.details[0].message).toMatch(/must stay on the layout/);

    // Back to optional, for the tests that follow.
    await put(admin, '/admin/layouts/ACCOUNT', { sections, labels: { phone: 'Office phone' }, unique: ['phone'], unused: ['description'] }).expect(200);
    expect((await get(exec, '/meta/modules/ACCOUNT').expect(200)).body.customFields[0].required).toBe(false);
  });

  it('validates sections and fields', async () => {
    const e: Editor = (await get(admin, '/admin/layouts/ACCOUNT').expect(200)).body;
    const s = keysOf(e);
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections: [...s, { name: 'key DETAILS', fields: [] }] }).expect(400)).body.details[0].message).toMatch(/two sections/);
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections: [...s, { name: 'System', fields: [] }] }).expect(400)).body.details[0].message).toMatch(/kept by the app/);
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections: [...s, { name: 'More', fields: ['name'] }] }).expect(400)).body.details[0].message).toMatch(/one place/);
    expect((await put(admin, '/admin/layouts/ACCOUNT', { sections: s, unique: ['billingAddress'] }).expect(400)).body.details[0].message).toMatch(/cannot be unique/);
  });

  it('resets to the default layout', async () => {
    const e: Editor = (await w.http().delete(api('/admin/layouts/ACCOUNT')).set(bearer(admin)).expect(200)).body;
    expect(e.sections[0]!.name).not.toBe('Key details');
    const meta = (await get(admin, '/meta/modules/ACCOUNT').expect(200)).body;
    expect(meta.fields.find((f: { name: string }) => f.name === 'phone')).toMatchObject({ label: 'Phone', unique: false });
    await post(admin, '/accounts', { name: 'Fourth', phone: '+91 22 4000 1000' }).expect(201);
  });
});

describe('picklist values', () => {
  interface Picklist { values: string[]; defaults: string[] | null; keep: string[]; editable: boolean; usage: { value: string; count: number }[]; sharedWith: string[] }
  type PField = EditorField & { picklist?: Picklist };
  const fieldOf = async (module: string, key: string): Promise<PField> => {
    const e: Editor & { unused: PField[] } = (await get(admin, `/admin/layouts/${module}`).expect(200)).body;
    return [...e.sections.flatMap((s) => s.fields), ...e.unused].find((f) => f.key === key) as PField;
  };
  const sectionsOf = async (module: string) => keysOf((await get(admin, `/admin/layouts/${module}`).expect(200)).body);
  const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);

  it('adds and removes standard values; records keep a removed value, new ones cannot pick it', async () => {
    const source = await fieldOf('LEAD', 'leadSource');
    expect(source.picklist).toMatchObject({ editable: true, sharedWith: ['Contacts', 'Deals'] });
    expect((await fieldOf('LEAD', 'leadStatus')).picklist!.keep).toEqual(expect.arrayContaining(['New', 'Converted']));
    expect((await fieldOf('QUOTE', 'status')).picklist).toMatchObject({ editable: false });

    const lead = (await post(exec, '/leads', { lastName: 'Old source', leadSource: 'Trade Show' }).expect(201)).body;
    const values = [...source.picklist!.values.filter((v) => v !== 'Trade Show'), 'Exhibition'];
    const sections = await sectionsOf('LEAD');
    await put(admin, '/admin/layouts/LEAD', { sections, picklists: { leadSource: values } }).expect(200);

    // The record keeps its value, and an edit that leaves it alone is fine.
    expect((await get(exec, `/leads/${lead.id}`).expect(200)).body.leadSource).toBe('Trade Show');
    await patch(exec, `/leads/${lead.id}`, { company: 'Acme', leadSource: 'Trade Show' }).expect(200);
    expect((await fieldOf('LEAD', 'leadSource')).picklist!.usage).toContainEqual({ value: 'Trade Show', count: 1 });

    // New choices offer the new list, on every module sharing it.
    expect((await post(exec, '/leads', { lastName: 'New', leadSource: 'Trade Show' }).expect(400)).body.details[0].path).toBe('leadSource');
    await post(exec, '/leads', { lastName: 'New', leadSource: 'Exhibition' }).expect(201);
    await post(exec, '/contacts', { lastName: 'Shared', leadSource: 'Exhibition' }).expect(201);
    const meta = (await get(exec, '/meta/modules/CONTACT').expect(200)).body;
    const options = meta.fields.find((f: { name: string }) => f.name === 'leadSource').options;
    expect(options).toContain('Exhibition');
    expect(options).not.toContain('Trade Show');

    // Values the app relies on stay; the app's own lists cannot change; no repeats.
    const status = (await fieldOf('LEAD', 'leadStatus')).picklist!.values;
    expect((await put(admin, '/admin/layouts/LEAD', { sections, picklists: { leadStatus: status.filter((v) => v !== 'Converted') } }).expect(400)).body.message).toMatch(/used by the app/);
    expect((await put(admin, '/admin/layouts/LEAD', { sections, picklists: { leadSource: ['Web', 'web'] } }).expect(400)).body.message).toMatch(/twice/);
    expect((await put(admin, '/admin/layouts/QUOTE', { sections: await sectionsOf('QUOTE'), picklists: { status: ['Draft'] } }).expect(400)).body.message).toMatch(/set by the app/);

    // Back to the app's list.
    await put(admin, '/admin/layouts/LEAD', { sections, picklists: { leadSource: source.picklist!.defaults } }).expect(200);
    expect((await fieldOf('LEAD', 'leadSource')).picklist!.values).toEqual(source.picklist!.defaults);
  });

  it('changes custom picklist values without touching records', async () => {
    await post(admin, '/admin/custom-fields', { module: 'LEAD', apiName: 'tier', label: 'Tier', type: 'PICKLIST', options: { values: ['Gold', 'Silver'] } }).expect(201);
    await post(admin, '/admin/custom-fields', { module: 'LEAD', apiName: 'tags', label: 'Tags', type: 'MULTI_PICKLIST', options: { values: ['A', 'B'] } }).expect(201);
    const lead = (await post(exec, '/leads', { lastName: 'Tiered', customFields: { tier: 'Silver', tags: ['A', 'B'] } }).expect(201)).body;
    expect((await fieldOf('LEAD', 'customFields.tier')).picklist!.usage).toEqual([{ value: 'Silver', count: 1 }]);

    await put(admin, '/admin/layouts/LEAD', { sections: await sectionsOf('LEAD'), picklists: { 'customFields.tier': ['Gold', 'Platinum'], 'customFields.tags': ['A', 'C'] } }).expect(200);
    expect((await fieldOf('LEAD', 'customFields.tier')).picklist!.values).toEqual(['Gold', 'Platinum']);

    const kept = (await get(exec, `/leads/${lead.id}`).expect(200)).body;
    expect(kept.customFields).toMatchObject({ tier: 'Silver', tags: ['A', 'B'] });
    await patch(exec, `/leads/${lead.id}`, { customFields: { tier: 'Silver', tags: ['B', 'C'] } }).expect(200);
    await post(exec, '/leads', { lastName: 'Late', customFields: { tier: 'Silver' } }).expect(400);
    await post(exec, '/leads', { lastName: 'Late', customFields: { tier: 'Platinum', tags: ['C'] } }).expect(201);
  });
});
