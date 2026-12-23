import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let manager: TestUser;
let exec: TestUser;
let other: TestUser;
let accountId: string;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object) => w.http().post(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const PUNE = { lat: 18.5204, lng: 73.8567 };
const CUSTOMER = { lat: 18.5304, lng: 73.8467 };
// About 2 km north-east of the customer.
const AWAY = { lat: 18.5454, lng: 73.8617 };

const visit = async (title: string) => (await post(exec, '/meetings', {
  title, startsAt: new Date(Date.now() + 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
  meetingType: 'Field visit', visitPurpose: 'Demo / POC', accountId,
}).expect(201)).body;

beforeAll(async () => {
  w = await createWorld();
  manager = await w.user({ role: 'ceo/sales', profile: 'Sales Manager', name: 'Mona Manager' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  other = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Om Other' });
  accountId = (await post(exec, '/accounts', { name: 'Pune Traders', billingStateCode: '27' }).expect(201)).body.id;
});
afterAll(async () => { await w.close(); });

describe('field visits (DSR)', () => {
  it('asks for consent and a started day before taking location', async () => {
    const v = await visit('Demo at Pune Traders');
    expect((await post(exec, `/meetings/${v.id}/check-in`, { ...CUSTOMER, accuracy: 20 }).expect(409)).body.code).toBe('LOCATION_CONSENT');
    await post(exec, '/field/consent', { agree: true }).expect(200);
    expect((await post(exec, `/meetings/${v.id}/check-in`, { ...CUSTOMER, accuracy: 20 }).expect(409)).body.code).toBe('DAY_NOT_STARTED');
    expect((await post(exec, '/field/day/start', { startFrom: 'Office', vehicle: 'Hovercraft', ...PUNE }).expect(400)).body.details[0].path).toBe('vehicle');
    const day = (await post(exec, '/field/day/start', { startFrom: 'Office', vehicle: 'Two-wheeler', ...PUNE, accuracy: 15 }).expect(201)).body;
    expect(day).toMatchObject({ startFrom: 'Office', vehicle: 'Two-wheeler', endAt: null });
    expect((await post(exec, '/field/day/start', { startFrom: 'Home', vehicle: 'Two-wheeler', ...PUNE }).expect(409)).body.code).toBe('DAY_STARTED');
  });

  it('checks in against the customer location, flags a check-in away from it, and ends the day with the kilometres', async () => {
    const today = (await get(exec, '/field/today').expect(200)).body;
    const first = today.visits[0];
    expect(today).toMatchObject({ consent: true, geofenceMeters: 300 });
    expect((await post(other, `/meetings/${first.id}/check-in`, { ...CUSTOMER }).expect((r) => { if (![403, 404].includes(r.status)) throw new Error(String(r.status)); })));
    // The customer has no location yet: this check-in saves it.
    expect((await post(exec, `/meetings/${first.id}/check-in`, { ...CUSTOMER, accuracy: 250, saveCustomerLocation: true }).expect(400)).body.details[0].path).toBe('accuracy');
    const inn = (await post(exec, `/meetings/${first.id}/check-in`, { ...CUSTOMER, accuracy: 25, saveCustomerLocation: true }).expect(200)).body;
    expect(inn).toMatchObject({ meetingType: 'Field visit', onSite: true, checkInDistance: 0, account: { hasLocation: true } });
    expect((await post(exec, `/meetings/${first.id}/check-in`, { ...CUSTOMER }).expect(409)).body.code).toBe('ALREADY_CHECKED_IN');
    const out = (await post(exec, `/meetings/${first.id}/check-out`, { ...CUSTOMER, outcome: 'Demo done; wants a POC', nextAction: 'Send POC plan', followUpDate: '2027-01-05' }).expect(200)).body;
    expect(out).toMatchObject({ status: 'Held', outcome: 'Demo done; wants a POC', followUpDate: '2027-01-05' });

    const second = await visit('Payment follow-up');
    expect((await post(exec, `/meetings/${second.id}/check-out`, { ...AWAY }).expect(409)).body.code).toBe('NOT_CHECKED_IN');
    const away = (await post(exec, `/meetings/${second.id}/check-in`, { ...AWAY, accuracy: 10 }).expect(200)).body;
    expect(away.onSite).toBe(false);
    expect(away.checkInDistance).toBeGreaterThan(1500);
    expect(away.checkInDistance).toBeLessThan(3000);

    expect((await post(exec, '/field/day/end', { ...PUNE, manualKm: '20' }).expect(400)).body.details[0].path).toBe('manualReason');
    const ended = (await post(exec, '/field/day/end', { ...PUNE, accuracy: 12 }).expect(200)).body;
    expect(ended.legs.map((l: { from: string; to: string }) => `${l.from} → ${l.to}`)).toEqual([
      'Start (office) → Pune Traders', 'Pune Traders → Pune Traders', 'Pune Traders → Day end',
    ]);
    // Routing is off in tests: straight line × 1.3, marked as an estimate.
    expect(ended.routeSource).toBe('ESTIMATE');
    expect(Number(ended.routeKm)).toBeGreaterThan(5);
    expect(Number(ended.routeKm)).toBeLessThan(10);
    expect(ended.km).toBe(ended.routeKm);
    expect((await post(exec, '/field/day/end', { ...PUNE }).expect(409)).body.code).toBe('DAY_ENDED');
    expect((await post(exec, `/meetings/${(await visit('Late')).id}/check-in`, { ...AWAY }).expect(409)).body.code).toBe('DAY_ENDED');

    const fixed = (await w.http().patch(api(`/field/days/${ended.id}`)).set(bearer(exec)).send({ manualKm: '9.5', manualReason: 'Odometer' }).expect(200)).body;
    expect(fixed).toMatchObject({ manualKm: '9.50', km: '9.50' });
  });

  it("shows the manager who visited whom, on site or not, and the day's kilometres", async () => {
    const r = (await get(manager, '/reports/field-visits').expect(200)).body;
    const day = r.days.find((d: { user: { name: string } }) => d.user.name === 'Esha Exec');
    expect(day).toMatchObject({ startFrom: 'Office', km: '9.50' });
    expect(day.visits.map((v: { title: string; onSite: boolean | null }) => [v.title, v.onSite])).toEqual(
      expect.arrayContaining([['Demo at Pune Traders', true], ['Payment follow-up', false]]),
    );
    expect(r.summary.find((s: { user: { name: string } }) => s.user.name === 'Esha Exec')).toMatchObject({ days: 1, checkedIn: 2, onSite: 1, offSite: 1, km: '9.50' });
    // A peer does not see another executive's day.
    expect((await get(other, '/reports/field-visits').expect(200)).body.days).toEqual([]);
  });
});

describe('conveyance claims', () => {
  const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);

  it('claims ended days at the vehicle rate, approved by the manager and paid by an admin', async () => {
    const admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
    expect((await patch(manager, '/conveyance/rates', { rates: { 'Two-wheeler': '5' } }).expect((r) => { if (![400, 403].includes(r.status)) throw new Error(String(r.status)); })));
    await patch(admin, '/conveyance/rates', { rates: { 'Two-wheeler': '5', 'Four-wheeler': '12', 'Public transport': '0', 'Company vehicle': '0' } }).expect(200);

    const today = istToday();
    const mine = (await get(exec, `/conveyance?from=${today}&to=${today}`).expect(200)).body;
    expect(mine.rates['Two-wheeler']).toBe('5.00');
    expect(mine.unclaimed).toMatchObject({ totalKm: '9.50', amount: '47.50' });
    expect(mine.unclaimed.lines[0]).toMatchObject({ vehicle: 'Two-wheeler', km: '9.50', rate: '5.00', amount: '47.50', manual: true, manualReason: 'Odometer' });

    const claim = (await post(exec, '/conveyance/claims', { from: today, to: today }).expect(201)).body;
    expect(claim).toMatchObject({ status: 'Submitted', amount: '47.50', canWithdraw: true, canDecide: false });
    expect((await post(exec, '/conveyance/claims', { from: today, to: today }).expect(409)).body.code).toBe('NOTHING_TO_CLAIM');
    // A claimed day is fixed.
    const dayId = claim.lines[0].fieldDayId;
    expect((await patch(exec, `/field/days/${dayId}`, { manualKm: '30', manualReason: 'More' }).expect(409)).body.code).toBe('DAY_CLAIMED');

    // Not the person themself, not a peer.
    await post(exec, `/conveyance/claims/${claim.id}/approve`, {}).expect(403);
    await post(other, `/conveyance/claims/${claim.id}/approve`, {}).expect(404);
    expect((await get(manager, '/conveyance/claims?status=Submitted').expect(200)).body.claims.map((c: { id: string; canDecide: boolean }) => [c.id, c.canDecide])).toEqual([[claim.id, true]]);
    expect((await post(manager, `/conveyance/claims/${claim.id}/reject`, {}).expect(400)).body.details[0].path).toBe('note');

    await post(manager, `/conveyance/claims/${claim.id}/pay`, {}).expect(403);
    const approved = (await post(manager, `/conveyance/claims/${claim.id}/approve`, { note: 'OK' }).expect(200)).body;
    expect(approved).toMatchObject({ status: 'Approved', decidedBy: { name: 'Mona Manager' }, canPay: false });
    expect((await post(manager, `/conveyance/claims/${claim.id}/approve`, {}).expect(409)).body.code).toBe('CLAIM_DECIDED');
    await w.http().delete(api(`/conveyance/claims/${claim.id}`)).set(bearer(exec)).expect(409);
    const paid = (await post(admin, `/conveyance/claims/${claim.id}/pay`, { reference: 'NEFT 123' }).expect(200)).body;
    expect(paid).toMatchObject({ status: 'Paid', paymentReference: 'NEFT 123', paidBy: { name: 'Asha Admin' } });
  });

  it('frees the days of a rejected or withdrawn claim', async () => {
    const today = istToday();
    // The paid claim above holds today's day; a new person's day shows the flow on its own.
    await post(other, '/field/consent', { agree: true }).expect(200);
    await post(other, '/field/day/start', { startFrom: 'Home', vehicle: 'Four-wheeler', ...PUNE }).expect(201);
    await post(other, '/field/day/end', { ...AWAY, manualKm: '10', manualReason: 'Odometer' }).expect(200);
    const c1 = (await post(other, '/conveyance/claims', { from: today, to: today }).expect(201)).body;
    expect(c1.amount).toBe('120.00');
    await w.http().delete(api(`/conveyance/claims/${c1.id}`)).set(bearer(other)).expect(200);
    const c2 = (await post(other, '/conveyance/claims', { from: today, to: today, notes: 'Again' }).expect(201)).body;
    await post(manager, `/conveyance/claims/${c2.id}/reject`, { note: 'Attach the odometer photo' }).expect(200);
    const again = (await get(other, `/conveyance?from=${today}&to=${today}`).expect(200)).body;
    expect(again.unclaimed.totalKm).toBe('10.00');
    expect(again.claims.map((c: { status: string }) => c.status)).toEqual(['Rejected']);
  });
});
