import { unzipSync, strFromU8 } from 'fflate';
import type { TransferColumn } from './columns';
import { columnHint, templateColumns, templateWorkbook } from './template';
import { readXlsx } from './xlsx';
import { buildWorkbook, columnName, XlsxWriter, isoToSerial, STYLE, xmlEscape } from './xlsx-write';

const limits = { maxRows: 1000, maxColumns: 50, maxCell: 40_000 };
const parts = (b: Buffer) => Object.fromEntries(Object.entries(unzipSync(b)).map(([k, v]) => [k, strFromU8(v)]));

describe('Excel (.xlsx) writer', () => {
  it('writes what the import reader reads back: text, numbers and dates', () => {
    const file = buildWorkbook((w) => {
      const s = w.sheet({ name: 'Leads', freezeHeader: true, autoFilter: true });
      s.row(['Name', 'Amount', 'Closing', 'Met at', 'Notes'], STYLE.header);
      s.row(['Acme & Sons <India> "Pvt"', 125000.5, { date: '2027-03-31' }, { dateTime: '2027-03-31 14:05' }, 'line one\nline two']);
      s.row(['=SUM(1,2)', 0, null, '', '_x0041_ stays \u0007']);
    });
    const t = readXlsx(file, limits);
    expect(t.sheet).toBe('Leads');
    expect(t.headers).toEqual(['Name', 'Amount', 'Closing', 'Met at', 'Notes']);
    expect(t.rows).toEqual([
      ['Acme & Sons <India> "Pvt"', '125000.5', '2027-03-31', '2027-03-31 14:05', 'line one\nline two'],
      // A formula-looking value stays text; control characters survive as Excel's escape.
      ['=SUM(1,2)', '0', '', '', '_x0041_ stays \u0007'],
    ]);
    const xml = parts(file);
    expect(xml['xl/worksheets/sheet1.xml']).not.toContain('<f>');
    expect(xml['xl/worksheets/sheet1.xml']).toContain('state="frozen"');
    expect(xml['xl/worksheets/sheet1.xml']).toContain('<autoFilter ref="A1:E3"/>');
    expect(xml['xl/workbook.xml']).toContain("'Leads'!$A$1:$E$3");
  });

  it('streams a large sheet in pieces', () => {
    const chunks: number[] = [];
    let final = false;
    const w = new XlsxWriter((c, f) => { chunks.push(c.length); final ||= f; });
    const s = w.sheet({ name: 'Big' });
    s.row(['Name', 'N']);
    for (let i = 0; i < 20_000; i++) s.row([`Record ${i} ${'x'.repeat(i % 50)}`, i]);
    w.finish();
    expect(final).toBe(true);
    expect(chunks.length).toBeGreaterThan(2);
  });

  it('names columns, escapes XML and turns dates into Excel serial days', () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA']);
    expect(xmlEscape('a<b & "c"')).toBe('a&lt;b &amp; &quot;c&quot;');
    expect(isoToSerial('2025-01-01')).toBe(45658);
    expect(isoToSerial('2025-01-01 12:00')).toBe(45658.5);
    expect(isoToSerial('soon')).toBeUndefined();
  });
});

describe('Excel import template', () => {
  const col = (c: Partial<TransferColumn> & { key: string }): TransferColumn =>
    ({ label: c.key, type: 'text', required: false, importable: true, matchable: false, ...c });
  const cols = [
    col({ key: 'recordNo', label: 'Record ID', importable: false, matchable: true }),
    col({ key: 'company', label: 'Company' }),
    col({ key: 'lastName', label: 'Last name', required: true }),
    col({ key: 'status', label: 'Lead status', type: 'picklist', options: ['New', 'Contacted'] }),
    col({ key: 'dnc', label: 'Do not call', type: 'boolean' }),
    col({ key: 'followUp', label: 'Follow up', type: 'date' }),
    col({ key: 'ownerId', label: 'Owner', type: 'lookup', lookup: 'USER' }),
  ];

  it('puts mandatory columns first and leaves out what cannot be imported', () => {
    expect(templateColumns(cols).map((c) => c.key)).toEqual(['lastName', 'company', 'status', 'dnc', 'followUp', 'ownerId']);
  });

  it('is a workbook the importer reads straight back, with dropdowns, instructions and a hidden list sheet', () => {
    const file = templateWorkbook('Leads', cols);
    // Read as the importer does: the first visible sheet, its first row naming the columns (no rows yet).
    expect(() => readXlsx(file, limits)).toThrow('The file has column names but no rows');
    const xml = parts(file);
    const sheet = xml['xl/worksheets/sheet1.xml']!;
    expect([...sheet.matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]))
      .toEqual(['Last name', 'Company', 'Lead status', 'Do not call', 'Follow up', 'Owner']);
    expect(sheet).toMatch(/<c r="A1" t="inlineStr" s="4">/);
    expect(sheet).toMatch(/<c r="B1" t="inlineStr" s="3">/);
    const filled = buildWorkbook((w) => { const d = w.sheet({ name: 'Leads' }); d.row(['Last name', 'Company']); d.row(['Rao', 'Rao Textiles']); });
    expect(readXlsx(filled, limits).rows).toEqual([['Rao', 'Rao Textiles']]);
    expect(sheet).toContain('sqref="C2:C2001"><formula1>Lists!$A$2:$A$3</formula1>');
    expect(sheet).toContain('sqref="D2:D2001"><formula1>Lists!$B$2:$B$3</formula1>');
    expect(sheet).toMatch(/<col min="5" max="5" width="\d+" customWidth="1" style="1"\/>/);
    expect(xml['xl/workbook.xml']).toMatch(/<sheet name="Lists" sheetId="3" state="hidden"/);
    expect(xml['xl/worksheets/sheet2.xml']).toContain('One of: New, Contacted');
    expect(xml['xl/worksheets/sheet2.xml']).toContain('The email or name of a user');
  });

  it('explains every kind of column in plain words', () => {
    expect(columnHint(col({ key: 'a', type: 'MULTI_PICKLIST', options: ['A', 'B'] }))).toBe('One or more of, separated by ";": A, B');
    expect(columnHint(col({ key: 'a', type: 'lookup', lookup: 'ACCOUNT' }))).toBe('The name or Record ID of an account that already exists');
    expect(columnHint(col({ key: 'a', type: 'currency' }))).toMatch(/rupees/);
  });
});
