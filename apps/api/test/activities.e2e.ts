import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

/** Tasks, meetings (participants, sharing) and notes on records, and what happens to them when a lead converts. */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;
let exec2: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const del = (u: TestUser, path: string) => w.http().delete(api(path)).set(bearer(u));
const filter = (field: string, value: string) => `filter=${encodeURIComponent(JSON.stringify([{ field, op: 'eq', value }]))}`;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Esha Exec' });
  exec2 = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive', name: 'Om Other' });
});
afterAll(async () => { await w.close(); });

describe('tasks', () => {
  it('numbers tasks, links the deal’s account, stamps completion and shows on the deal and the account', async () => {
    const account = (await post(exec, '/accounts', { name: 'Tata Teas' }).expect(201)).body;
    const deal = (await post(exec, '/deals', { name: 'Tea CRM', accountId: account.id }).expect(201)).body;
    const task = (await post(exec, '/tasks', { subject: 'Send proposal', dueDate: '2027-01-15', dealId: deal.id }).expect(201)).body;
    expect(task).toMatchObject({
      recordNo: expect.stringMatching(/^TK-\d{6}$/), status: 'Not Started', priority: 'Normal', completedAt: null,
      dealId: deal.id, accountId: account.id, ownerId: exec.id, deal: { id: deal.id, name: 'Tea CRM' },
    });

    const done = (await patch(exec, `/tasks/${task.id}`, { status: 'Completed' }).expect(200)).body;
    expect(done.completedAt).toEqual(expect.any(String));
    expect((await patch(exec, `/tasks/${task.id}`, { status: 'In Progress' }).expect(200)).body.completedAt).toBeNull();

    expect((await get(exec, `/tasks?${filter('accountId', account.id)}`).expect(200)).body.items.map((t: { id: string }) => t.id)).toEqual([task.id]);
    expect((await get(exec, `/tasks?${filter('dealId', deal.id)}`).expect(200)).body.items).toHaveLength(1);
    // Someone else's own-scope view does not see it.
    expect((await get(exec2, `/tasks/${task.id}`)).status).toBe(404);

    const meta = (await get(exec, '/meta/modules/DEAL').expect(200)).body;
    expect(meta.features.activities).toBe('dealId');
    const taskMeta = (await get(exec, '/meta/modules/TASK').expect(200)).body;
    expect(taskMeta.fields.find((f: { name: string }) => f.name === 'dealId')).toMatchObject({ group: 'what' });
    expect(taskMeta.fields.find((f: { name: string }) => f.name === 'contactId')).toMatchObject({ group: 'who' });
  });

  it('links the contact’s account, unless the task is about something else, and follows a change of contact', async () => {
    const acme = (await post(exec, '/accounts', { name: 'Acme Ltd' }).expect(201)).body;
    const beta = (await post(exec, '/accounts', { name: 'Beta Ltd' }).expect(201)).body;
    const other = (await post(exec, '/accounts', { name: 'Gamma Ltd' }).expect(201)).body;
    const a = (await post(exec, '/contacts', { lastName: 'Shah', accountId: acme.id }).expect(201)).body;
    const b = (await post(exec, '/contacts', { lastName: 'Bose', accountId: beta.id }).expect(201)).body;
    const loner = (await post(exec, '/contacts', { lastName: 'Solo' }).expect(201)).body;

    const t = (await post(exec, '/tasks', { subject: 'Follow up', dueDate: '2030-01-10', contactId: a.id }).expect(201)).body;
    expect(t).toMatchObject({ contactId: a.id, accountId: acme.id, account: { id: acme.id, name: 'Acme Ltd' } });
    // A new contact brings its own account in place of the one the old contact brought…
    expect((await patch(exec, `/tasks/${t.id}`, { contactId: b.id }).expect(200)).body.accountId).toBe(beta.id);
    // …and none when it has none.
    expect((await patch(exec, `/tasks/${t.id}`, { contactId: loner.id }).expect(200)).body.accountId).toBeNull();

    // An account picked on purpose stays.
    const chosen = (await post(exec, '/tasks', { subject: 'Intro', dueDate: '2030-01-10', contactId: a.id, accountId: other.id }).expect(201)).body;
    expect(chosen.accountId).toBe(other.id);
    expect((await patch(exec, `/tasks/${chosen.id}`, { contactId: b.id }).expect(200)).body.accountId).toBe(other.id);
    // Calls and meetings do the same.
    const call = (await post(exec, '/calls', { subject: 'Ring', startsAt: '2030-01-01T10:00:00+05:30', contactId: a.id }).expect(201)).body;
    expect(call.accountId).toBe(acme.id);
  });

  it('needs a due date', async () => {
    const res = await post(exec, '/tasks', { subject: 'No date' }).expect(400);
    expect(res.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'dueDate' })]));
    const t = (await post(exec, '/tasks', { subject: 'Dated', dueDate: '2030-02-01' }).expect(201)).body;
    await patch(exec, `/tasks/${t.id}`, { dueDate: null }).expect(400);
    expect((await get(exec, '/meta/modules/TASK').expect(200)).body.fields.find((f: { name: string }) => f.name === 'dueDate').required).toBe(true);
  });

  it('keeps a lead’s task to the lead alone', async () => {
    const lead = (await post(exec, '/leads', { lastName: 'Rao', company: 'Rao Mills' }).expect(201)).body;
    const account = (await post(exec, '/accounts', { name: 'Other Co' }).expect(201)).body;
    const res = await post(exec, '/tasks', { subject: 'Call', dueDate: '2030-01-10', leadId: lead.id, accountId: account.id }).expect(400);
    expect(res.body.message).toMatch(/lead’s task or meeting cannot also be linked/);
  });
});

describe('meetings', () => {
  it('checks the times, keeps participants, and lets invited users open the meeting', async () => {
    const contact = (await post(exec, '/contacts', { lastName: 'Iyer', email: 'iyer@example.com' }).expect(201)).body;
    const bad = await post(exec, '/meetings', { title: 'Demo', startsAt: '2027-01-10T11:00:00+05:30', endsAt: '2027-01-10T10:00:00+05:30' }).expect(400);
    expect(bad.body.message).toMatch(/ends before it starts/);

    const m = (await post(exec, '/meetings', {
      title: 'Demo', startsAt: '2027-01-10T10:00:00+05:30', endsAt: '2027-01-10T11:00:00+05:30', location: 'Zoom',
      contactId: contact.id, participants: [{ kind: 'USER', id: exec2.id }, { kind: 'CONTACT', id: contact.id }, { kind: 'USER', id: exec2.id }],
    }).expect(201)).body;
    expect(m).toMatchObject({ recordNo: expect.stringMatching(/^MT-\d{6}$/), status: 'Planned', allDay: false });
    expect(m.participants).toEqual([
      { kind: 'USER', id: exec2.id, name: 'Om Other', email: exec2.email },
      { kind: 'CONTACT', id: contact.id, name: 'Iyer', email: 'iyer@example.com' },
    ]);

    // Invited: can open it, cannot change it.
    expect((await get(exec2, `/meetings/${m.id}`).expect(200)).body.title).toBe('Demo');
    expect((await patch(exec2, `/meetings/${m.id}`, { title: 'Mine' }).expect(403)).body.code).toBe('READ_ONLY_RECORD');

    // Taken off the list: no longer sees it.
    const after = (await patch(exec, `/meetings/${m.id}`, { participants: [{ kind: 'CONTACT', id: contact.id }] }).expect(200)).body;
    expect(after.participants.map((p: { kind: string }) => p.kind)).toEqual(['CONTACT']);
    expect((await get(exec2, `/meetings/${m.id}`)).status).toBe(404);

    expect((await post(exec, '/meetings', {
      title: 'X', startsAt: '2027-01-10T10:00:00Z', endsAt: '2027-01-10T11:00:00Z', participants: [{ kind: 'CONTACT', id: exec.id }],
    }).expect(400)).body.message).toMatch(/No contact with id/);
  });
});

describe('notes', () => {
  it('adds, edits and deletes notes on a record, by the record’s and the profile’s rules, with timeline events', async () => {
    const account = (await post(exec, '/accounts', { name: 'Noted Ltd' }).expect(201)).body;
    const note = (await post(exec, '/notes', { module: 'account', recordId: account.id, title: 'Call', body: 'Wants a demo next week' }).expect(201)).body;
    expect(note).toMatchObject({ module: 'ACCOUNT', title: 'Call', body: 'Wants a demo next week', author: { id: exec.id, name: 'Esha Exec' }, edited: false, can: { edit: true, delete: true } });

    const list = (await get(exec, `/notes?module=ACCOUNT&recordId=${account.id}`).expect(200)).body;
    expect(list).toMatchObject({ canAdd: true, items: [{ id: note.id }] });

    // A user who cannot see the account cannot read or add notes on it.
    expect((await get(exec2, `/notes?module=ACCOUNT&recordId=${account.id}`)).status).toBe(404);
    expect((await post(exec2, '/notes', { module: 'ACCOUNT', recordId: account.id, body: 'hi' })).status).toBe(404);

    // The admin sees it and may edit anyone's note; the author edits their own.
    const edited = (await patch(exec, `/notes/${note.id}`, { body: 'Wants a demo on Monday' }).expect(200)).body;
    expect(edited.body).toBe('Wants a demo on Monday');
    const adminNote = (await post(admin, '/notes', { module: 'ACCOUNT', recordId: account.id, body: 'Credit check done' }).expect(201)).body;
    const asExec = (await get(exec, `/notes?module=ACCOUNT&recordId=${account.id}`).expect(200)).body.items;
    expect(asExec.find((n: { id: string }) => n.id === adminNote.id).can).toEqual({ edit: false, delete: false });
    expect((await patch(exec, `/notes/${adminNote.id}`, { body: 'x' }).expect(403)).body.message).toMatch(/only edit notes you wrote/);
    await del(admin, `/notes/${note.id}`).expect(204);

    const timeline = (await get(exec, `/accounts/${account.id}/timeline`).expect(200)).body.items as { action: string }[];
    expect(timeline.map((t) => t.action)).toEqual(expect.arrayContaining(['NOTE_ADDED', 'NOTE_UPDATED', 'NOTE_DELETED']));
    expect((await post(exec, '/notes', { module: 'ACCOUNT', recordId: account.id, body: '   ' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });
});

describe('lead conversion', () => {
  it('moves the lead’s tasks and meetings to the contact, account and deal, and its notes to the contact', async () => {
    const lead = (await post(exec, '/leads', { firstName: 'Meena', lastName: 'Shah', company: 'Shah Exports' }).expect(201)).body;
    const task = (await post(exec, '/tasks', { subject: 'Qualify', dueDate: '2030-01-10', leadId: lead.id }).expect(201)).body;
    const meeting = (await post(exec, '/meetings', {
      title: 'Intro', startsAt: '2027-02-01T10:00:00Z', endsAt: '2027-02-01T10:30:00Z', leadId: lead.id, participants: [{ kind: 'LEAD', id: lead.id }],
    }).expect(201)).body;
    await post(exec, '/notes', { module: 'LEAD', recordId: lead.id, body: 'Met at the trade show' }).expect(201);

    const conv = (await post(exec, `/leads/${lead.id}/convert`, { deal: { name: 'Shah AMC' } }).expect(200)).body;
    expect((await get(exec, `/tasks/${task.id}`).expect(200)).body).toMatchObject({
      leadId: null, contactId: conv.contactId, accountId: conv.accountId, dealId: conv.dealId,
    });
    const m = (await get(exec, `/meetings/${meeting.id}`).expect(200)).body;
    expect(m).toMatchObject({ leadId: null, contactId: conv.contactId, dealId: conv.dealId });
    expect(m.participants).toEqual([expect.objectContaining({ kind: 'CONTACT', id: conv.contactId, name: 'Meena Shah' })]);
    expect((await get(exec, `/notes?module=CONTACT&recordId=${conv.contactId}`).expect(200)).body.items.map((n: { body: string }) => n.body)).toEqual(['Met at the trade show']);
  });
});
