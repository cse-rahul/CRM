import { TEST_OUTBOX } from '../src/core/mail/mail.service';
import { ActivityScheduler } from '../src/modules/activities/activity.scheduler';
import { stepDate, stepMoment } from '../src/modules/activities/repeat';
import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/** Calls, reminders, repeating activities and notifications. */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let exec2: TestUser;
let scheduler: ActivityScheduler;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const filter = (field: string, value: string) => `filter=${encodeURIComponent(JSON.stringify([{ field, op: 'eq', value }]))}`;
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

interface Note { id: string; kind: string; title: string; body: string | null; module: string; recordId: string; path: string; readAt: string | null }
const mine = async (u: TestUser) => (await get(u, '/notifications').expect(200)).body as { items: Note[]; unread: number };

beforeAll(async () => {
  w = await createWorld();
  scheduler = w.app.get(ActivityScheduler);
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  exec2 = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Om Other' });
});
afterAll(async () => { await w.close(); });

describe('repeat arithmetic', () => {
  it('steps dates and keeps the IST time of day', () => {
    const jan31 = new Date('2030-01-31T00:00:00Z');
    expect(stepDate(jan31, 'Monthly', 1).toISOString().slice(0, 10)).toBe('2030-02-28');
    expect(stepDate(jan31, 'Monthly', 2).toISOString().slice(0, 10)).toBe('2030-03-31');
    expect(stepDate(new Date('2028-02-29T00:00:00Z'), 'Yearly', 1).toISOString().slice(0, 10)).toBe('2029-02-28');
    expect(stepDate(jan31, 'Weekly', 1).toISOString().slice(0, 10)).toBe('2030-02-07');
    // 00:30 IST on 31 Jan is 19:00 UTC on 30 Jan: the month step works on the IST date (28 Feb 00:30 IST), not the UTC one.
    expect(stepMoment(new Date('2030-01-30T19:00:00Z'), 'Monthly', 1).toISOString()).toBe('2030-02-27T19:00:00.000Z');
  });
});

describe('calls', () => {
  it('numbers calls, links the deal’s account, sets the reminder from the start and shows on the deal', async () => {
    const account = (await post(exec, '/accounts', { name: 'Call Co' }).expect(201)).body;
    const deal = (await post(exec, '/deals', { name: 'Call deal', accountId: account.id }).expect(201)).body;
    const startsAt = '2030-06-10T10:00:00+05:30';
    const call = (await post(exec, '/calls', { subject: 'Discovery call', startsAt, reminder: '15 minutes before', dealId: deal.id }).expect(201)).body;
    expect(call).toMatchObject({
      recordNo: expect.stringMatching(/^CL-\d{6}$/), callType: 'Outbound', status: 'Scheduled', accountId: account.id,
      reminderAt: '2030-06-10T04:15:00.000Z', reminderSentAt: null, repeat: 'Never',
    });
    const moved = (await patch(exec, `/calls/${call.id}`, { startsAt: '2030-06-11T10:00:00+05:30' }).expect(200)).body;
    expect(moved.reminderAt).toBe('2030-06-11T04:15:00.000Z');
    expect((await patch(exec, `/calls/${call.id}`, { reminder: 'None' }).expect(200)).body.reminderAt).toBeNull();

    const logged = (await post(exec, '/calls', {
      subject: 'Follow-up', status: 'Completed', callType: 'Inbound', startsAt: minutesFromNow(-30), durationMinutes: 12, result: 'Interested', dealId: deal.id,
    }).expect(201)).body;
    expect(logged).toMatchObject({ status: 'Completed', durationMinutes: 12, result: 'Interested' });
    expect((await get(exec, `/calls?${filter('dealId', deal.id)}`).expect(200)).body.items).toHaveLength(2);
    await post(exec, '/calls', { subject: 'Long', startsAt: minutesFromNow(10), durationMinutes: 2000 }).expect(400);
  });
});

describe('reminders', () => {
  it('turns due reminders into notifications and emails, once, and again after the time changes', async () => {
    const task = (await post(exec, '/tasks', { subject: 'Chase payment', dueDate: '2030-01-15', reminderAt: minutesFromNow(-1) }).expect(201)).body;
    const meeting = (await post(exec, '/meetings', {
      title: 'Board review', startsAt: minutesFromNow(10), endsAt: minutesFromNow(70), location: 'Room 2', reminder: '15 minutes before',
      participants: [{ kind: 'USER', id: exec2.id }],
    }).expect(201)).body;
    const later = (await post(exec, '/tasks', { subject: 'Not yet', dueDate: '2030-01-10', reminderAt: minutesFromNow(60) }).expect(201)).body;
    TEST_OUTBOX.length = 0;

    await scheduler.tick();
    const n1 = await mine(exec);
    const reminders = n1.items.filter((n) => n.kind === 'REMINDER');
    expect(reminders.map((n) => n.recordId).sort()).toEqual([task.id, meeting.id].sort());
    expect(reminders.find((n) => n.recordId === task.id)).toMatchObject({ title: 'Task reminder: Chase payment', path: `/tasks/${task.id}`, readAt: null });
    expect(reminders.find((n) => n.recordId === meeting.id)?.body).toMatch(/Room 2/);
    expect(n1.items.some((n) => n.recordId === later.id)).toBe(false);
    // The invited user is reminded too.
    expect((await mine(exec2)).items.filter((n) => n.kind === 'REMINDER').map((n) => n.recordId)).toEqual([meeting.id]);
    expect(TEST_OUTBOX.filter((m) => m.to === exec.email && m.subject === 'Task reminder: Chase payment')).toHaveLength(1);
    expect(TEST_OUTBOX.find((m) => m.to === exec2.email && m.subject === 'Meeting reminder: Board review')?.text).toContain(`/meetings/${meeting.id}`);
    expect((await get(exec, `/tasks/${task.id}`).expect(200)).body.reminderSentAt).toEqual(expect.any(String));

    // A second pass sends nothing more.
    const count = n1.items.length;
    TEST_OUTBOX.length = 0;
    await scheduler.tick();
    expect((await mine(exec)).items).toHaveLength(count);
    expect(TEST_OUTBOX.filter((m) => m.to === exec.email)).toHaveLength(0);

    // Moving the reminder arms it again; a completed task does not remind.
    const rearmed = (await patch(exec, `/tasks/${task.id}`, { reminderAt: minutesFromNow(-0.5) }).expect(200)).body;
    expect(rearmed.reminderSentAt).toBeNull();
    const done = (await post(exec, '/tasks', { subject: 'Done already', dueDate: '2030-01-10', status: 'Completed', reminderAt: minutesFromNow(-1) }).expect(201)).body;
    await scheduler.tick();
    const n2 = await mine(exec);
    expect(n2.items.filter((n) => n.recordId === task.id)).toHaveLength(2);
    expect(n2.items.some((n) => n.recordId === done.id)).toBe(false);

    // The reminder bookkeeping stays off the timeline.
    const audit = await w.db.tx((tx) => tx.auditEvent.findMany({ where: { module: 'TASK', recordId: task.id, actorType: 'SYSTEM' } }), { tenantId: w.tenant.tenantId });
    expect(audit).toHaveLength(0);
  });
});

describe('repeating activities', () => {
  it('makes the next task when one is completed, monthly to the month’s end, until the end date', async () => {
    const t = (await post(exec, '/tasks', { subject: 'Monthly GST filing', dueDate: '2030-01-31', repeat: 'Monthly', repeatUntil: '2030-03-15', reminderAt: '2030-01-30T04:30:00.000Z' }).expect(201)).body;
    await patch(exec, `/tasks/${t.id}`, { status: 'Completed' }).expect(200);
    const series = async () => (await get(exec, `/tasks?${filter('subject', 'Monthly GST filing')}&sort=dueDate`).expect(200)).body.items as Record<string, unknown>[];
    let all = await series();
    expect(all.map((x) => x.dueDate)).toEqual(['2030-01-31', '2030-02-28']);
    const next = all[1]!;
    expect(next).toMatchObject({ status: 'Not Started', repeat: 'Monthly', repeatUntil: '2030-03-15', ownerId: exec.id, reminderAt: '2030-02-27T04:30:00.000Z' });
    expect(next.recordNo).not.toBe(t.recordNo);
    // Reopening and completing again does not repeat twice.
    await patch(exec, `/tasks/${t.id}`, { status: 'In Progress' }).expect(200);
    await patch(exec, `/tasks/${t.id}`, { status: 'Completed' }).expect(200);
    expect(await series()).toHaveLength(2);
    // The next one (28 Mar) would fall after the end date.
    await patch(exec, `/tasks/${next.id as string}`, { status: 'Completed' }).expect(200);
    all = await series();
    expect(all).toHaveLength(2);
  });

  it('repeats a meeting with its participants when it starts, and an overdue daily task once', async () => {
    const contact = (await post(exec, '/contacts', { lastName: 'Weekly' }).expect(201)).body;
    const starts = new Date(Date.now() - 60 * 60_000);
    const m = (await post(exec, '/meetings', {
      title: 'Weekly sync', startsAt: starts.toISOString(), endsAt: new Date(starts.getTime() + 30 * 60_000).toISOString(), repeat: 'Weekly',
      reminder: '5 minutes before', participants: [{ kind: 'USER', id: exec2.id }, { kind: 'CONTACT', id: contact.id }],
    }).expect(201)).body;
    const overdue = (await post(exec, '/tasks', { subject: 'Daily standup notes', dueDate: '2026-01-01', repeat: 'Daily' }).expect(201)).body;

    await scheduler.tick();
    const meetings = (await get(exec, `/meetings?${filter('title', 'Weekly sync')}&sort=startsAt`).expect(200)).body.items as Record<string, unknown>[];
    expect(meetings).toHaveLength(2);
    const next = (await get(exec, `/meetings/${meetings[1]!.id as string}`).expect(200)).body;
    expect(new Date(next.startsAt).getTime()).toBe(starts.getTime() + 7 * 86_400_000);
    expect(new Date(next.endsAt).getTime() - new Date(next.startsAt).getTime()).toBe(30 * 60_000);
    expect(next).toMatchObject({ status: 'Planned', repeat: 'Weekly', reminderSentAt: null });
    expect(new Date(next.reminderAt).getTime()).toBe(new Date(next.startsAt).getTime() - 5 * 60_000);
    expect(next.participants.map((p: { id: string }) => p.id).sort()).toEqual([exec2.id, contact.id].sort());
    // The invited user can open the new one too.
    await get(exec2, `/meetings/${next.id}`).expect(200);
    expect((await get(exec, `/meetings/${m.id}`).expect(200)).body.repeatedAt).toEqual(expect.any(String));

    const tasks = (await get(exec, `/tasks?${filter('subject', 'Daily standup notes')}&sort=dueDate`).expect(200)).body.items as { dueDate: string }[];
    expect(tasks).toHaveLength(2);
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    expect(tasks[1]!.dueDate).toBe(today);

    await scheduler.tick();
    expect((await get(exec, `/meetings?${filter('title', 'Weekly sync')}`).expect(200)).body.items).toHaveLength(2);
    expect(overdue.id).toBeDefined();
  });
});

describe('notifications', () => {
  it('tells people about work given to them and meetings they are invited to, and marks them read', async () => {
    const task = (await post(admin, '/tasks', { subject: 'Prepare quote', dueDate: '2030-01-10', ownerId: exec.id }).expect(201)).body;
    await post(exec, '/tasks', { subject: 'My own', dueDate: '2030-01-10' }).expect(201);
    const meeting = (await post(exec, '/meetings', {
      title: 'Kick-off', startsAt: '2030-07-01T10:00:00+05:30', endsAt: '2030-07-01T11:00:00+05:30', participants: [{ kind: 'USER', id: exec2.id }],
    }).expect(201)).body;

    const forExec = await mine(exec);
    const assigned = forExec.items.filter((n) => n.kind === 'ASSIGNED');
    expect(assigned.map((n) => n.title)).toEqual(['Asha Admin gave you a task: Prepare quote']);
    expect(assigned[0]).toMatchObject({ recordId: task.id, path: `/tasks/${task.id}` });

    const forExec2 = await mine(exec2);
    const invite = forExec2.items.find((n) => n.kind === 'INVITED' && n.recordId === meeting.id);
    expect(invite?.title).toBe('Esha Exec invited you to a meeting: Kick-off');
    expect(invite?.body).toMatch(/2030/);
    // Saving the meeting again does not invite again.
    await patch(exec, `/meetings/${meeting.id}`, { location: 'Office', participants: [{ kind: 'USER', id: exec2.id }] }).expect(200);
    expect((await mine(exec2)).items.filter((n) => n.kind === 'INVITED' && n.recordId === meeting.id)).toHaveLength(1);

    // Handing it on tells the new owner.
    await patch(exec, `/tasks/${task.id}`, { ownerId: exec2.id }).expect(200);
    expect((await mine(exec2)).items.some((n) => n.kind === 'ASSIGNED' && n.recordId === task.id)).toBe(true);

    // Emails go out after the write commits, on the next pass.
    TEST_OUTBOX.length = 0;
    await scheduler.tick();
    expect(TEST_OUTBOX.some((m) => m.to === exec.email && m.subject === 'Asha Admin gave you a task: Prepare quote')).toBe(true);

    // Read one, then all; nobody else can read yours.
    const before = (await mine(exec)).unread;
    expect(before).toBeGreaterThan(0);
    await w.http().post(api(`/notifications/${assigned[0]!.id}/read`)).set(bearer(exec2)).expect(404);
    await w.http().post(api(`/notifications/${assigned[0]!.id}/read`)).set(bearer(exec)).expect(204);
    expect((await mine(exec)).unread).toBe(before - 1);
    const all = await w.http().post(api('/notifications/read-all')).set(bearer(exec)).expect(201);
    expect(all.body.updated).toBe(before - 1);
    expect((await mine(exec)).unread).toBe(0);
    expect((await get(exec, '/notifications?unread=true').expect(200)).body.items).toEqual([]);
  });
});
