import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';
import { unzipSync, strFromU8 } from 'fflate';
import { readXlsx } from '../src/core/transfer/xlsx';
import { ImportRetention } from '../src/core/transfer/retention';
import { buildXlsx } from './xlsx-fixture';

/** Record IDs on every record, CSV export and CSV import (check, run, resume-safe, undo). */
let w: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
const post = (u: TestUser, path: string, body: object = {}) => w.http().post(api(path)).set(bearer(u)).send(body);
const put = (u: TestUser, path: string, body: object) => w.http().put(api(path)).set(bearer(u)).send(body);
const patch = (u: TestUser, path: string, body: object) => w.http().patch(api(path)).set(bearer(u)).send(body);
const get = (u: TestUser, path: string) => w.http().get(api(path)).set(bearer(u));
const upload = (u: TestUser, module: string, csv: string, fileName = 'file.csv') =>
  w.http().post(api(`/imports?module=${module}&fileName=${fileName}`)).set(bearer(u)).set('Content-Type', 'text/csv').send(csv);
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** A binary download as a Buffer. */
const binary = (u: TestUser, path: string) => get(u, path).buffer(true)
  .parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
const csvOf = (res: { text: string }) => res.text.replace(/^\ufeff/, '').trim().split('\r\n');

async function finished(u: TestUser, id: string) {
  for (let i = 0; i < 100; i++) {
    const job = (await get(u, `/imports/${id}`).expect(200)).body;
    if (!['RUNNING', 'VALIDATED'].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('import did not finish');
}

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator', name: 'Asha Admin' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
  await post(admin, '/admin/custom-fields', { module: 'ACCOUNT', apiName: 'region', label: 'Region', type: 'PICKLIST', options: { values: ['North', 'West'] } }).expect(201);
  await post(admin, '/admin/custom-fields', { module: 'ACCOUNT', apiName: 'erp_code', label: 'ERP code', type: 'TEXT' }).expect(201);
});
afterAll(async () => { await w.close(); });

describe('record IDs', () => {
  it('numbers every new record per module, in order, even when many are made at once', async () => {
    const made = await Promise.all(Array.from({ length: 8 }, (_, i) => post(admin, '/leads', { lastName: `Parallel ${i}` }).expect(201)));
    const ids = made.map((r) => r.body.recordNo as string).sort();
    expect(ids).toEqual(['LD-000001', 'LD-000002', 'LD-000003', 'LD-000004', 'LD-000005', 'LD-000006', 'LD-000007', 'LD-000008']);
    expect((await post(admin, '/accounts', { name: 'First Account' }).expect(201)).body.recordNo).toBe('AC-000001');
  });

  it('cannot be set or changed, and finds the record from the list search and global search', async () => {
    await post(admin, '/leads', { lastName: 'Sneaky', recordNo: 'LD-999999' }).expect(400);
    const lead = (await post(admin, '/leads', { lastName: 'Findable' }).expect(201)).body;
    await patch(admin, `/leads/${lead.id}`, { recordNo: 'LD-000001' }).expect(400);
    await patch(admin, `/leads/${lead.id}`, { company: 'Findable Co' }).expect(200);
    expect((await get(admin, `/leads/${lead.id}`).expect(200)).body.recordNo).toBe(lead.recordNo);
    const list = (await get(admin, `/leads?q=${lead.recordNo}`).expect(200)).body.items;
    expect(list.map((r: { id: string }) => r.id)).toEqual([lead.id]);
    const hits = (await get(admin, `/search?q=${lead.recordNo}`).expect(200)).body.items as { recordId: string }[];
    expect(hits.map((h) => h.recordId)).toContain(lead.id);
  });

  it('lets settings managers change the prefix and digits for new records, never backwards, never shared', async () => {
    await get(exec, '/admin/record-ids').expect(403);
    const list = (await get(admin, '/admin/record-ids').expect(200)).body as { module: string; next: string; issued: number }[];
    expect(list.find((r) => r.module === 'LEAD')).toMatchObject({ next: 'LD-000010', issued: 9 });
    expect(list.find((r) => r.module === 'CONTACT')).toMatchObject({ next: 'CT-000001', issued: 0 });

    expect((await put(admin, '/admin/record-ids/LEAD', { prefix: 'AC-', padding: 6 }).expect(400)).body.message).toMatch(/Accounts already use/);
    expect(JSON.stringify((await put(admin, '/admin/record-ids/LEAD', { prefix: 'L1', padding: 6 }).expect(400)).body)).toMatch(/End the prefix/);
    expect((await put(admin, '/admin/record-ids/LEAD', { prefix: 'LD-', padding: 6, nextNumber: 3 }).expect(400)).body.message).toMatch(/only move forward/);
    const saved = (await put(admin, '/admin/record-ids/LEAD', { prefix: 'lead/', padding: 4, nextNumber: 500 }).expect(200)).body;
    expect(saved).toMatchObject({ prefix: 'LEAD/', next: 'LEAD/0500' });
    expect((await post(admin, '/leads', { lastName: 'After change' }).expect(201)).body.recordNo).toBe('LEAD/0500');
    // A contact made before any setting exists gets the default prefix; settings can create its counter too.
    expect((await put(admin, '/admin/record-ids/CONTACT', { prefix: 'CON-', padding: 5 }).expect(200)).body.next).toBe('CON-00001');
    expect((await post(admin, '/contacts', { lastName: 'Counter' }).expect(201)).body.recordNo).toBe('CON-00001');
  });
});

describe('export', () => {
  it('exports what the list shows, with readable values, safe against spreadsheet formulas, and audits it', async () => {
    await post(admin, '/accounts', {
      name: '=HYPERLINK("http://evil")', billingStateCode: '27', website: 'https://acme.example',
      billingAddress: { line1: '1 MG Road', city: 'Pune', stateCode: '27', pincode: '411001' }, customFields: { region: 'West' },
    }).expect(201);
    const res = await get(admin, `/exports/ACCOUNT?filter=${encodeURIComponent(JSON.stringify([{ field: 'billingStateCode', op: 'eq', value: '27' }]))}`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text.startsWith('\ufeff')).toBe(true);
    const [header, ...rows] = csvOf(res);
    expect(header).toMatch(/^Record ID,Account name,/);
    expect(header).toContain('Billing address: City');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(rows[0]).toContain('Maharashtra');
    expect(rows[0]).toContain('Asha Admin'); // owner by name
    expect(rows[0]).toContain('West');

    const chosen = csvOf(await get(admin, '/exports/ACCOUNT?columns=name,billingAddress').expect(200));
    expect(chosen[0]).toBe('Record ID,Account name,Billing address: Line 1,Billing address: Line 2,Billing address: City,Billing address: State,Billing address: PIN code,Billing address: Country');

    const audit = (await get(admin, '/audit?action=EXPORT').expect(200)).body.items as { module: string; metadata: { rows: number } }[];
    expect(audit.some((a) => a.module === 'ACCOUNT' && a.metadata.rows === 1)).toBe(true);
  });

  it('exports to Excel with typed cells, and the file imports straight back to update the same records', async () => {
    const res = await binary(admin, `/exports/ACCOUNT?format=xlsx&filter=${encodeURIComponent(JSON.stringify([{ field: 'billingStateCode', op: 'eq', value: '27' }]))}`).expect(200);
    expect(res.headers['content-type']).toBe(XLSX);
    expect(res.headers['content-disposition']).toMatch(/accounts-\d{4}-\d{2}-\d{2}\.xlsx/);
    const file = res.body as Buffer;
    const t = readXlsx(file, { maxRows: 100, maxColumns: 200, maxCell: 40_000 });
    expect(t.sheet).toBe('Accounts');
    expect(t.headers[0]).toBe('Record ID');
    expect(t.rows).toHaveLength(1);
    const cell = (label: string) => t.rows[0]![t.headers.indexOf(label)];
    // Text stays text in Excel: no apostrophe, and never a formula.
    expect(cell('Account name')).toBe('=HYPERLINK("http://evil")');
    expect(strFromU8(unzipSync(file)['xl/worksheets/sheet1.xml']!)).not.toContain('<f>');
    expect(cell('Billing address: State')).toBe('Maharashtra');
    expect(cell('Region')).toBe('West');
    const created = t.headers.findIndex((h) => /^Created/.test(h));
    if (created >= 0) expect(t.rows[0]![created]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    const up = (await w.http().post(api('/imports?module=ACCOUNT&fileName=accounts.xlsx')).set(bearer(admin)).set('Content-Type', XLSX).send(file).expect(201)).body;
    expect(up.suggested['0']).toBe('recordNo');
    const conf = (await put(admin, `/imports/${up.job.id}`, { mapping: up.suggested, mode: 'UPDATE', matchField: 'recordNo' }).expect(200)).body;
    expect(conf.summary).toMatchObject({ total: 1, update: 1, failed: 0 });

    const audit = (await get(admin, '/audit?action=EXPORT').expect(200)).body.items as { module: string; metadata: { format?: string } }[];
    expect(audit.some((a) => a.module === 'ACCOUNT' && a.metadata.format === 'xlsx')).toBe(true);
  });

  it('needs the export permission', async () => {
    await get(exec, '/exports/LEAD').expect(403);
  });
});

describe('import', () => {
  it('checks every row before anything is written, then imports in the background and reports problems', async () => {
    const csv = [
      'Account Name,Billing City,Billing Line,PIN,State,Owner,Region,ERP code,Phone',
      'Kolkata Kites,Kolkata,2 Park St,700016,West Bengal,ASHA ADMIN,north,ERP-1,+91 33 1234 5678',
      'Delhi Darts,Delhi,3 CP,110001,07,,West,ERP-2,',
      'Bad State Co,Nowhere,4 X Rd,123456,Atlantis,,North,ERP-3,',
      'Bad Region Co,Pune,5 FC Rd,411004,27,,South,ERP-4,',
      ',Pune,6 FC Rd,411004,27,,North,ERP-5,',
    ].join('\r\n');
    await upload(exec, 'ACCOUNT', csv).expect(403);
    const up = (await upload(admin, 'ACCOUNT', csv, 'accounts.csv').expect(201)).body;
    expect(up.job).toMatchObject({ status: 'MAPPING', totalRows: 5 });
    expect(up.suggested).toMatchObject({ 0: 'name', 5: 'ownerId', 6: 'customFields.region', 7: 'customFields.erp_code', 8: 'phone' });

    const mapping = {
      ...up.suggested, 1: 'billingAddress.city', 2: 'billingAddress.line1', 3: 'billingAddress.pincode', 4: 'billingAddress.stateCode',
    };
    const conf = (await put(admin, `/imports/${up.job.id}`, { mapping, mode: 'CREATE' }).expect(200)).body;
    expect(conf.job.status).toBe('VALIDATED');
    expect(conf.summary).toMatchObject({ total: 5, create: 2, failed: 3 });
    const issues = conf.summary.issues.map((i: { row: number; message: string }) => `${i.row}: ${i.message}`);
    expect(issues).toEqual([
      expect.stringMatching(/^4: Billing address: "Atlantis" is not an Indian state/),
      expect.stringMatching(/^5: Region: "South" is not one of the values/),
      expect.stringMatching(/^6: Account name is required/),
    ]);
    expect((await get(admin, '/accounts?q=Kolkata').expect(200)).body.items).toHaveLength(0); // nothing written yet

    await post(admin, `/imports/${up.job.id}/start`).expect(201);
    await post(admin, `/imports/${up.job.id}/start`).expect(409);
    const done = await finished(admin, up.job.id);
    expect(done).toMatchObject({ status: 'DONE', processedRows: 5, createdCount: 2, failedCount: 3 });

    const kolkata = (await get(admin, '/accounts?q=Kolkata Kites').expect(200)).body.items[0];
    expect(kolkata).toMatchObject({ recordNo: expect.stringMatching(/^AC-\d{6}$/), phone: '+91 33 1234 5678', customFields: { region: 'North', erp_code: 'ERP-1' } });
    expect(kolkata.billingAddress).toEqual({ line1: '2 Park St', city: 'Kolkata', stateCode: '19', pincode: '700016', country: 'IN' });
    expect(kolkata.ownerId).toBe(admin.id);
    const timeline = (await get(admin, `/accounts/${kolkata.id}/timeline`).expect(200)).body.items as { action: string; actorType: string }[];
    expect(timeline.find((t) => t.action === 'CREATE')?.actorType).toBe('IMPORT');

    const problems = csvOf(await get(admin, `/imports/${up.job.id}/problems`).expect(200));
    expect(problems[0]).toBe('Line,Result,Reason,Record ID,Account Name,Billing City,Billing Line,PIN,State,Owner,Region,ERP code,Phone');
    expect(problems.slice(1).map((l) => l.split(',')[0])).toEqual(['4', '5', '6']);

    // Each outcome as a page of rows (line, reason, Record ID, the file's cells) and as its own sheet.
    const failed = (await get(admin, `/imports/${up.job.id}/rows?status=FAILED&limit=2`).expect(200)).body;
    expect(failed.headers[0]).toBe('Account Name');
    expect(failed.items.map((r: { rowNumber: number }) => r.rowNumber)).toEqual([4, 5]);
    expect(failed.items[0]).toMatchObject({ status: 'FAILED', message: expect.stringMatching(/Atlantis/), recordNo: null, cells: expect.arrayContaining(['Bad State Co']) });
    expect(failed.nextAfter).toBe(5);
    expect((await get(admin, `/imports/${up.job.id}/rows?status=FAILED&after=5`).expect(200)).body).toMatchObject({ items: [{ rowNumber: 6 }], nextAfter: null });
    const added = (await get(admin, `/imports/${up.job.id}/rows?status=CREATED`).expect(200)).body.items;
    expect(added.map((r: { recordNo: string }) => r.recordNo)).toEqual([kolkata.recordNo, expect.stringMatching(/^AC-/)]);
    const addedSheet = await get(admin, `/imports/${up.job.id}/problems?status=CREATED`).expect(200);
    expect(addedSheet.headers['content-disposition']).toMatch(/accounts-added\.csv/);
    expect(csvOf(addedSheet)[1]).toMatch(new RegExp(`^2,Added,,${kolkata.recordNo},Kolkata Kites`));
    await get(admin, `/imports/${up.job.id}/rows?status=NOPE`).expect(400);

    const history = (await get(admin, '/imports?module=ACCOUNT').expect(200)).body;
    expect(history[0]).toMatchObject({ id: up.job.id, status: 'DONE', createdByName: 'Asha Admin' });
  });

  it('updates by Record ID or a field, creates the rest, skips what exists, and refuses ambiguous matches', async () => {
    const kolkata = (await get(admin, '/accounts?q=Kolkata Kites').expect(200)).body.items[0];
    const csv = `Record ID,Account name,ERP code\r\n${kolkata.recordNo},Kolkata Kites Pvt Ltd,ERP-1A\r\n,Brand New Co,ERP-9\r\nAC-999999,Ghost,ERP-0\r\n`;
    const up = (await upload(admin, 'ACCOUNT', csv).expect(201)).body;
    const mapping = { 0: 'recordNo', 1: 'name', 2: 'customFields.erp_code' };
    await put(admin, `/imports/${up.job.id}`, { mapping, mode: 'UPDATE' }).expect(400); // match field needed
    const conf = (await put(admin, `/imports/${up.job.id}`, { mapping, mode: 'UPSERT', matchField: 'recordNo' }).expect(200)).body;
    expect(conf.summary).toMatchObject({ update: 1, create: 2, failed: 0 });
    await post(admin, `/imports/${up.job.id}/start`).expect(201);
    expect(await finished(admin, up.job.id)).toMatchObject({ status: 'DONE', updatedCount: 1, createdCount: 2 });
    const after = (await get(admin, `/accounts/${kolkata.id}`).expect(200)).body;
    expect(after).toMatchObject({ name: 'Kolkata Kites Pvt Ltd', recordNo: kolkata.recordNo, customFields: { erp_code: 'ERP-1A', region: 'North' } });

    // CREATE with a match field skips rows that exist (by a custom field here).
    const again = (await upload(admin, 'ACCOUNT', 'Name,ERP code\r\nDuplicate of Kolkata,erp-1a\r\nFresh One,ERP-77\r\n').expect(201)).body;
    const c2 = (await put(admin, `/imports/${again.job.id}`, { mapping: { 0: 'name', 1: 'customFields.erp_code' }, mode: 'CREATE', matchField: 'customFields.erp_code' }).expect(200)).body;
    expect(c2.summary).toMatchObject({ create: 1, skip: 1 });
    await post(admin, `/imports/${again.job.id}/start`).expect(201);
    expect(await finished(admin, again.job.id)).toMatchObject({ createdCount: 1, skippedCount: 1 });
    const skipped = (await get(admin, `/imports/${again.job.id}/rows?status=SKIPPED`).expect(200)).body.items;
    expect(skipped).toEqual([expect.objectContaining({
      rowNumber: 2, recordId: kolkata.id, recordNo: kolkata.recordNo, message: `Already exists as ${kolkata.recordNo} (same ERP code)`,
    })]);

    // An update that fails still points at the record it matched.
    const bad = (await upload(admin, 'ACCOUNT', `Record ID,Region\r\n${kolkata.recordNo},South\r\n`).expect(201)).body;
    await put(admin, `/imports/${bad.job.id}`, { mapping: { 0: 'recordNo', 1: 'customFields.region' }, mode: 'UPDATE', matchField: 'recordNo' }).expect(200);
    await post(admin, `/imports/${bad.job.id}/start`).expect(201);
    await finished(admin, bad.job.id);
    expect((await get(admin, `/imports/${bad.job.id}/rows?status=FAILED`).expect(200)).body.items[0]).toMatchObject({
      recordNo: kolkata.recordNo, message: expect.stringMatching(/Region: "South" is not one of the values/),
    });

    // Two accounts named alike: a contact naming the account by name fails; by Record ID it works.
    await post(admin, '/accounts', { name: 'Twin Traders' }).expect(201);
    const twin2 = (await post(admin, '/accounts', { name: 'Twin Traders' }).expect(201)).body;
    const contacts = (await upload(admin, 'CONTACT', `Last name,Account\r\nOne,Twin Traders\r\nTwo,${twin2.recordNo}\r\n`).expect(201)).body;
    const c3 = (await put(admin, `/imports/${contacts.job.id}`, { mapping: { 0: 'lastName', 1: 'accountId' }, mode: 'CREATE' }).expect(200)).body;
    expect(c3.summary).toMatchObject({ create: 1, failed: 1 });
    expect(c3.summary.issues[0].message).toMatch(/2 accounts match "Twin Traders". Use the Record ID/);
  });

  it('undoes the records an import created, keeping any someone has changed since', async () => {
    const up = (await upload(admin, 'LEAD', 'Last name,Company,Lead status\r\nUndo A,A Co,contacted\r\nUndo B,B Co,New\r\n').expect(201)).body;
    await put(admin, `/imports/${up.job.id}`, { mapping: { 0: 'lastName', 1: 'company', 2: 'leadStatus' }, mode: 'CREATE' }).expect(200);
    await post(admin, `/imports/${up.job.id}/start`).expect(201);
    await finished(admin, up.job.id);
    const a = (await get(admin, '/leads?q=Undo A').expect(200)).body.items[0];
    expect(a.leadStatus).toBe('Contacted');
    const b = (await get(admin, '/leads?q=Undo B').expect(200)).body.items[0];
    await patch(admin, `/leads/${b.id}`, { company: 'B Co (edited)' }).expect(200);
    const undo = (await post(admin, `/imports/${up.job.id}/undo`).expect(201)).body;
    expect(undo).toMatchObject({ removed: 1, kept: 1, job: { status: 'UNDONE' } });
    await get(admin, `/leads/${a.id}`).expect(404);
    await get(admin, `/leads/${b.id}`).expect(200);
    await post(admin, `/imports/${up.job.id}/undo`).expect(409);
  });

  it('imports an Excel workbook the same way, dates and numbers read from the cells', async () => {
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const file = buildXlsx([
      ['Account Name', 'Region', 'ERP code', 'Phone'],
      ['Excel Elephants', 'West', 9876543210, '+91 44 2222 3333'],
      ['Sheet Sparrows', 'north', { formula: '"ERP-"&ROW()', text: 'ERP-3' }, null],
    ]);
    const send = (u: TestUser, body: Buffer, name: string) =>
      w.http().post(api(`/imports?module=ACCOUNT&fileName=${name}`)).set(bearer(u)).set('Content-Type', XLSX).send(body);
    const up = (await send(admin, file, 'accounts.xlsx').expect(201)).body;
    expect(up.job).toMatchObject({ fileName: 'accounts.xlsx', totalRows: 2, headers: ['Account Name', 'Region', 'ERP code', 'Phone'] });
    expect(up.sample[0]).toEqual(['Excel Elephants', 'West', '9876543210', '+91 44 2222 3333']);
    const conf = (await put(admin, `/imports/${up.job.id}`, { mapping: up.suggested, mode: 'CREATE' }).expect(200)).body;
    expect(conf.summary).toMatchObject({ total: 2, create: 2, failed: 0 });
    await post(admin, `/imports/${up.job.id}/start`).expect(201);
    expect(await finished(admin, up.job.id)).toMatchObject({ status: 'DONE', createdCount: 2, failedCount: 0 });
    const made = (await get(admin, '/accounts?q=Sparrows').expect(200)).body.items[0];
    expect(made.customFields).toMatchObject({ region: 'North', erp_code: 'ERP-3' });
    expect((await send(admin, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]), 'old.xls').expect(400)).body.message).toMatch(/old \.xls file/);
  });

  it('refuses modules with line items, files that are not CSV, and mandatory fields left unmapped', async () => {
    expect((await upload(admin, 'QUOTE', 'Subject\r\nX\r\n').expect(422)).body.code).toBe('NOT_IMPORTABLE');
    expect((await upload(admin, 'LEAD', 'Last name\r\n"broken\r\n').expect(400)).body.message).toMatch(/never ends/);
    const up = (await upload(admin, 'LEAD', 'Company\r\nNo Name Co\r\n').expect(201)).body;
    expect((await put(admin, `/imports/${up.job.id}`, { mapping: { 0: 'company' }, mode: 'CREATE' }).expect(400)).body.message).toMatch(/Last name is mandatory/);
    const fields = (await get(admin, '/imports/fields/LEAD').expect(200)).body;
    expect(fields.columns.find((c: { key: string }) => c.key === 'recordNo')).toMatchObject({ importable: false, matchable: true });
    expect(fields.columns.find((c: { key: string }) => c.key === 'createdAt')).toBeUndefined();
  });

  it('keeps a finished import’s rows for 30 days, then removes them but keeps the job; cancels uploads never run', async () => {
    const tenantId = w.tenant.tenantId;
    const back = (id: string, days: number) => w.db.tx((tx) => tx.importJob.update({
      where: { id }, data: { finishedAt: new Date(Date.now() - days * 86_400_000), updatedAt: new Date(Date.now() - days * 86_400_000) },
    }), { tenantId });
    const rowsOf = (id: string) => w.db.tx((tx) => tx.importRow.count({ where: { jobId: id } }), { tenantId });

    const done = (await upload(admin, 'LEAD', 'Last name,Company\r\nKeep One,Keep Co\r\nKeep Two,Keep Co\r\n', 'keep.csv').expect(201)).body.job.id as string;
    await put(admin, `/imports/${done}`, { mapping: { 0: 'lastName', 1: 'company' }, mode: 'CREATE' }).expect(200);
    await post(admin, `/imports/${done}/start`).expect(201);
    const finishedJob = await finished(admin, done);
    expect(finishedJob.status).toBe('DONE');
    expect(new Date(finishedJob.rowsKeptUntil).getTime() - new Date(finishedJob.finishedAt).getTime()).toBe(30 * 86_400_000);
    const abandoned = (await upload(admin, 'LEAD', 'Last name\r\nNever Run\r\n', 'never.csv').expect(201)).body.job.id as string;
    const recent = (await upload(admin, 'LEAD', 'Last name\r\nJust Now\r\n', 'now.csv').expect(201)).body.job.id as string;

    const retention = w.app.get(ImportRetention);
    await back(done, 29);
    await retention.tick();
    expect(await rowsOf(done)).toBe(2); // still within 30 days

    await back(done, 31);
    await back(abandoned, 8);
    await retention.tick();
    expect(await rowsOf(done)).toBe(0);
    expect(await rowsOf(abandoned)).toBe(0);
    expect(await rowsOf(recent)).toBe(1);

    const job = (await get(admin, `/imports/${done}`).expect(200)).body;
    expect(job).toMatchObject({ status: 'DONE', createdCount: 2, rowsKeptUntil: null });
    expect(job.rowsPurgedAt).toBeTruthy();
    expect((await post(admin, `/imports/${done}/undo`).expect(409)).body.code).toBe('IMPORT_ROWS_REMOVED');
    expect((await get(admin, `/imports/${done}/rows?status=CREATED`).expect(200)).body.items).toEqual([]);
    // The records it made are untouched.
    expect((await get(admin, '/leads?q=Keep').expect(200)).body.items).toHaveLength(2);

    const gone = (await get(admin, `/imports/${abandoned}`).expect(200)).body;
    expect(gone).toMatchObject({ status: 'CANCELLED', error: expect.stringMatching(/Not run within 7 days/) });
    expect((await post(admin, `/imports/${abandoned}/start`).expect(409)).body.code).toBe('IMPORT_NOT_READY');
    // A second pass finds nothing more to do.
    expect((await retention.tick()).jobs).toBe(0);
  });

  it('gives an Excel template of the columns to fill, mandatory ones first, with dropdowns', async () => {
    const res = await binary(admin, '/imports/template/ACCOUNT').expect(200);
    expect(res.headers['content-type']).toBe(XLSX);
    expect(res.headers['content-disposition']).toContain('accounts-template.xlsx');
    const xml = Object.fromEntries(Object.entries(unzipSync(res.body as Buffer)).map(([k, v]) => [k, strFromU8(v)]));
    const headers = [...xml['xl/worksheets/sheet1.xml']!.matchAll(/<c r="[A-Z]+1"[^>]*><is><t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]);
    expect(headers[0]).toBe('Account name');
    expect(headers).toContain('Region');
    expect(headers).not.toContain('Record ID');
    expect(xml['xl/worksheets/sheet1.xml']).toContain('<dataValidation type="list"');
    expect(xml['xl/workbook.xml']).toContain('name="Instructions"');
    expect(xml['xl/worksheets/sheet2.xml']).toContain('One of: North, West');
    expect((await get(admin, '/imports/template/QUOTE').expect(422)).body.code).toBe('NOT_IMPORTABLE');
    await get(exec, '/imports/template/VENDOR').expect(403);
  });
});
