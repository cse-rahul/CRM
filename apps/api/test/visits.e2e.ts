import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let manager: TestUser;
let exec: TestUser;
let other: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
// Noon in India today, so the meeting falls on today's India date whatever the server's clock zone.
const at = (h: number) => new Date(Date.parse(`${today}T${String(h).padStart(2, '0')}:00:00+05:30`)).toISOString();

beforeAll(async () => {
  w = await createWorld();
  manager = await w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Mona Manager' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  other = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Om Other' });
});
afterAll(async () => { await w.close(); });

describe('customer visits', () => {
  it('records whom a salesperson met and why, and shows it to their manager', async () => {
    const accountId = (await post(exec, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
    const meta = (await get(exec, '/meta/modules/MEETING').expect(200)).body;
    const purpose = meta.fields.find((f: { name: string }) => f.name === 'visitPurpose');
    expect(purpose.options).toContain('Payment Follow-up');
    expect(meta.fields.some((f: { name: string }) => f.name === 'checkInAt')).toBe(false);
    await post(exec, '/meetings', {
      title: 'Payment', startsAt: at(11), endsAt: at(12), meetingType: 'Field visit', visitPurpose: 'Payment Follow-up', accountId,
      outcome: 'Cheque on Friday', nextAction: 'Collect cheque',
    }).expect(201);
    await post(exec, '/meetings', { title: 'Demo', startsAt: at(15), endsAt: at(16), meetingType: 'Online', onlinePlatform: 'Zoom', visitPurpose: 'Demo / POC', accountId }).expect(201);

    const r = (await get(manager, `/reports/visits?from=${today}&to=${today}`).expect(200)).body;
    expect(r.visits.map((v: { title: string; purpose: string; customer: { name: string }; user: { name: string } }) => [v.user.name, v.customer.name, v.purpose, v.title]))
      .toEqual([['Esha Exec', 'Pune Traders', 'Payment Follow-up', 'Payment'], ['Esha Exec', 'Pune Traders', 'Demo / POC', 'Demo']]);
    expect(r.visits[0]).toMatchObject({ day: today, type: 'Field visit', outcome: 'Cheque on Friday', nextAction: 'Collect cheque' });
    expect(r.people).toEqual([expect.objectContaining({ user: expect.objectContaining({ name: 'Esha Exec' }), visits: 2, customers: 1 })]);
    expect((await get(manager, `/reports/visits?from=${today}&to=${today}&type=Field%20visit`).expect(200)).body.visits).toHaveLength(1);
    // The same visits as a file.
    const csv = await get(manager, `/reports/visits/export?from=${today}&to=${today}&format=csv`).buffer(true).parse((res, cb) => { let b = ''; res.on('data', (c: Buffer) => { b += c; }); res.on('end', () => cb(null, b)); });
    {
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const lines = String(csv.body).replace(/^\ufeff/, '').trim().split(/\r?\n/);
      expect(lines[0]).toContain('Salesperson');
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain('Payment Follow-up');
    }
    const xlsx = await get(manager, `/reports/visits/export?from=${today}&to=${today}`).expect(200);
    expect(xlsx.headers['content-disposition']).toContain(`customer-visits-${today}-to-${today}.xlsx`);
    // An executive's profile does not export by default.
    await get(exec, `/reports/visits/export?from=${today}&to=${today}`).expect(403);
    // A peer does not see another executive's visits.
    expect((await get(other, `/reports/visits?from=${today}&to=${today}`).expect(200)).body.visits).toEqual([]);
  });
});

describe('meeting types', () => {
  const patch = (u: TestUser, path: string, body: object, version: number) => w.http().patch(api(path)).set(bearer(u)).set('If-Match', `"${version}"`).send(body);

  it('keeps an online meeting to its platform and link, and a field visit to its place and visit details', async () => {
    const meta = (await get(exec, '/meta/modules/MEETING').expect(200)).body;
    const shownFor = (name: string) => meta.fields.find((f: { name: string }) => f.name === name).visibleWhen?.in;
    expect(shownFor('meetingLink')).toEqual(['Online']);
    expect(shownFor('visitPurpose')).toEqual(['Field visit', 'Online']);
    expect(shownFor('location')).toEqual(['Meeting', 'Field visit']);

    const online = (await post(exec, '/meetings', {
      title: 'Teams review', startsAt: at(10), endsAt: at(11), meetingType: 'Online', onlinePlatform: 'Microsoft Teams',
      meetingLink: 'teams.microsoft.com/l/meetup-join/abc', location: 'Room 4', visitPurpose: 'Demo / POC',
    }).expect(201)).body;
    expect(online).toMatchObject({ onlinePlatform: 'Microsoft Teams', meetingLink: 'https://teams.microsoft.com/l/meetup-join/abc', location: null, visitPurpose: 'Demo / POC' });
    // An in-person meeting keeps neither a link nor a purpose.
    const inPerson = (await post(exec, '/meetings', { title: 'Office', startsAt: at(13), endsAt: at(14), meetingType: 'Meeting', meetingLink: 'zoom.us/j/1', visitPurpose: 'Demo / POC' }).expect(201)).body;
    expect(inPerson).toMatchObject({ meetingLink: null, visitPurpose: null });

    // Becoming a field visit drops the link; the place and purpose come with it.
    const visit = (await patch(exec, `/meetings/${online.id}`, { meetingType: 'Field visit', location: 'Pune Traders, FC Road', visitPurpose: 'General Meeting' }, online.version).expect(200)).body;
    expect(visit).toMatchObject({ meetingType: 'Field visit', onlinePlatform: null, meetingLink: null, location: 'Pune Traders, FC Road', visitPurpose: 'General Meeting' });
    expect((await post(exec, '/meetings', { title: 'x', startsAt: at(10), endsAt: at(11), meetingType: 'Online', meetingLink: 'not a link' }).expect(400)).body.details[0].path).toBe('meetingLink');
  });
});
