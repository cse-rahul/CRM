import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
const LOST = { module: 'LEAD', name: 'Lost needs a reason', conditionField: 'leadStatus', operator: 'IN', values: ['Lost Lead', 'Junk Lead'], requiredFields: ['customFields.lost_reason'] };

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
  await post(admin, '/admin/custom-fields', {
    module: 'LEAD', apiName: 'lost_reason', label: 'Lost reason', type: 'PICKLIST', options: { values: ['Price', 'Competition', 'No budget'] },
  }).expect(201);
  await post(admin, '/admin/custom-fields', { module: 'LEAD', apiName: 'competitor', label: 'Competitor', type: 'TEXT' }).expect(201);
});
afterAll(async () => { await w.close(); });

describe('field rules', () => {
  it('only administrators manage rules, and every field must exist', async () => {
    await post(exec, '/admin/field-rules', LOST).expect(403);
    const bad = async (body: object) => (await post(admin, '/admin/field-rules', { ...LOST, ...body }).expect(400)).body.details[0].path;
    expect(await bad({ conditionField: 'nope' })).toBe('conditionField');
    expect(await bad({ values: [] })).toBe('values');
    expect(await bad({ requiredFields: ['customFields.nothing'] })).toBe('requiredFields');
    expect(await bad({ requiredFields: ['name'] })).toBe('requiredFields');
    expect(await bad({ requiredFields: [] })).toBe('requiredFields');
    expect(await bad({ hideFields: ['customFields.lost_reason'] })).toBe('hideFields');
  });

  it('refuses to save a lost lead without the lost reason, from any client', async () => {
    const rule = (await post(admin, '/admin/field-rules', { ...LOST, showFields: ['customFields.competitor'] }).expect(201)).body;
    const meta = (await w.http().get(api('/meta/modules/LEAD')).set(bearer(exec)).expect(200)).body;
    expect(meta.fieldRules).toEqual([expect.objectContaining({ id: rule.id, conditionField: 'leadStatus', requiredFields: ['customFields.lost_reason'], askInPopup: true })]);

    const r = await post(exec, '/leads', { lastName: 'Rao', leadStatus: 'Lost Lead' }).expect(422);
    expect(r.body).toMatchObject({ code: 'FIELD_RULE', details: { fields: ['customFields.lost_reason'], rules: ['Lost needs a reason'] } });
    expect(r.body.message).toMatch(/Lost reason/);
    await post(exec, '/leads', { lastName: 'Rao', leadStatus: 'Lost Lead', customFields: { lost_reason: 'Price' } }).expect(201);

    // Moving an open lead to Lost asks for the reason too; other changes are not affected.
    const lead = (await post(exec, '/leads', { lastName: 'Iyer', leadStatus: 'Contacted' }).expect(201)).body;
    await patch(exec, `/leads/${lead.id}`, { company: 'Iyer & Co' }).expect(200);
    expect((await patch(exec, `/leads/${lead.id}`, { leadStatus: 'Junk Lead' }).expect(422)).body.details.fields).toEqual(['customFields.lost_reason']);
    const done = await patch(exec, `/leads/${lead.id}`, { leadStatus: 'Junk Lead', customFields: { lost_reason: 'No budget' } }).expect(200);
    expect(done.body).toMatchObject({ leadStatus: 'Junk Lead', customFields: { lost_reason: 'No budget' } });
  });

  it('stops enforcing a rule that is switched off or deleted', async () => {
    const rules = (await w.http().get(api('/admin/field-rules?module=LEAD')).set(bearer(admin)).expect(200)).body;
    await patch(admin, `/admin/field-rules/${rules[0].id}`, { isActive: false }).expect(200);
    await post(exec, '/leads', { lastName: 'Off', leadStatus: 'Lost Lead' }).expect(201);
    await patch(admin, `/admin/field-rules/${rules[0].id}`, { isActive: true }).expect(200);
    await post(exec, '/leads', { lastName: 'On', leadStatus: 'Lost Lead' }).expect(422);
    await w.http().delete(api(`/admin/field-rules/${rules[0].id}`)).set(bearer(admin)).expect(204);
    await post(exec, '/leads', { lastName: 'Gone', leadStatus: 'Lost Lead' }).expect(201);
  });
});
