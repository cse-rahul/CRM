import { formatRecordNo, RecordPrefix } from '../records/record-ids';
import { parseCsv, safeText, unsafeText, csvLine } from './csv';
import { suggestMapping } from './imports';
import {
  matchOption, matchOptions, parseBoolean, parseDate, parseDateTime, parseInteger, parseNumber, parseState,
} from './values';

const v = <T>(p: { value: T } | { error: string }) => ('value' in p ? p.value : `ERR ${p.error}`);
const limits = { maxRows: 100, maxColumns: 10, maxCell: 1000 };

describe('record IDs', () => {
  it('pads to the minimum digits and never cuts a longer number', () => {
    expect(formatRecordNo('LD-', 6, 42)).toBe('LD-000042');
    expect(formatRecordNo('LD-', 3, 123456)).toBe('LD-123456');
    expect(formatRecordNo('ACC', 4, 7)).toBe('ACC0007');
  });

  it('takes prefixes that end in a non-digit, so the number after them reads as one', () => {
    expect(RecordPrefix.parse(' ld- ')).toBe('LD-');
    expect(RecordPrefix.safeParse('LD2').success).toBe(false);
    expect(RecordPrefix.safeParse('-LD').success).toBe(false);
    expect(RecordPrefix.safeParse('VERYLONGPREFIX').success).toBe(false);
    expect(RecordPrefix.parse('INV/')).toBe('INV/');
  });
});

describe('dates', () => {
  it('reads day-first dates by default, ISO always, and month names', () => {
    expect(v(parseDate('31/03/2027', 'DMY'))).toBe('2027-03-31');
    expect(v(parseDate('3-4-27', 'DMY'))).toBe('2027-04-03');
    expect(v(parseDate('2027-03-31', 'MDY'))).toBe('2027-03-31');
    expect(v(parseDate('03/31/2027', 'MDY'))).toBe('2027-03-31');
    expect(v(parseDate('05-Jan-2027', 'DMY'))).toBe('2027-01-05');
    expect(v(parseDate('5 January 2027', 'DMY'))).toBe('2027-01-05');
    expect(v(parseDate('Jan 5, 2027', 'DMY'))).toBe('2027-01-05');
    expect(v(parseDate('31/03/2027 00:00', 'DMY'))).toBe('2027-03-31');
  });

  it('reads Excel serial days and refuses dates that do not exist', () => {
    expect(v(parseDate('45658', 'DMY'))).toBe('2025-01-01');
    expect(v(parseDate('31/02/2027', 'DMY'))).toMatch(/^ERR .*not a date/);
    expect(v(parseDate('31/03/2027 14:30', 'DMY'))).toMatch(/date only/);
    expect(v(parseDate('tomorrow', 'DMY'))).toMatch(/31\/03\/2027/);
  });

  it('reads times as Indian time unless a zone is given', () => {
    expect(v(parseDateTime('31/03/2027 14:30', 'DMY'))).toBe('2027-03-31T09:00:00.000Z');
    expect(v(parseDateTime('31/03/2027 2:30 PM', 'DMY'))).toBe('2027-03-31T09:00:00.000Z');
    expect(v(parseDateTime('31/03/2027 12:15 am', 'DMY'))).toBe('2027-03-30T18:45:00.000Z');
    expect(v(parseDateTime('2027-03-31T09:00:00Z', 'DMY'))).toBe('2027-03-31T09:00:00.000Z');
    expect(v(parseDateTime('31/03/2027', 'DMY'))).toBe('2027-03-30T18:30:00.000Z');
    expect(v(parseDateTime('31/03/2027 25:00', 'DMY'))).toMatch(/^ERR/);
  });
});

describe('numbers', () => {
  it('reads Indian grouping, currency signs, percentages and accounting negatives', () => {
    expect(v(parseNumber('₹1,25,000.50', { maxScale: 2 }))).toBe('125000.50');
    expect(v(parseNumber('Rs. 500', { maxScale: 2 }))).toBe('500');
    expect(v(parseNumber('18%', { maxScale: 2 }))).toBe('18');
    expect(v(parseNumber('(500)', { negative: true, maxScale: 2 }))).toBe('-500');
    expect(v(parseNumber('-500', { maxScale: 2 }))).toMatch(/cannot be negative/);
    expect(v(parseNumber('1.2E+05', { maxScale: 2 }))).toBe('120000');
    expect(v(parseNumber('.5', { maxScale: 2 }))).toBe('0.5');
    expect(v(parseNumber('10.500', { maxScale: 2 }))).toBe('10.50');
    expect(v(parseNumber('10.555', { maxScale: 2 }))).toMatch(/2 decimal places/);
    expect(v(parseNumber('12abc'))).toMatch(/not a number/);
  });

  it('reads whole numbers', () => {
    expect(v(parseInteger('1,200'))).toBe(1200);
    expect(v(parseInteger('12.0'))).toBe(12);
    expect(v(parseInteger('12.5'))).toMatch(/whole number/);
  });
});

describe('yes/no, picklists and states', () => {
  it('reads the usual ways of saying yes and no', () => {
    expect(v(parseBoolean('Yes'))).toBe(true);
    expect(v(parseBoolean('0'))).toBe(false);
    expect(v(parseBoolean('maybe'))).toMatch(/Yes or No/);
  });

  it('matches picklist values ignoring case and punctuation, and returns the stored spelling', () => {
    const opts = ['Attempted to Contact', 'Pre-Qualified', 'New'];
    expect(v(matchOption('pre qualified', opts, 'Status'))).toBe('Pre-Qualified');
    expect(v(matchOption('ATTEMPTED TO CONTACT', opts, 'Status'))).toBe('Attempted to Contact');
    expect(v(matchOption('Lost', opts, 'Status'))).toMatch(/Status: "Lost" is not one of the values/);
    expect(v(matchOptions('new; pre-qualified, New', opts, 'Tags'))).toEqual(['New', 'Pre-Qualified']);
  });

  it('reads a GST state by code or name', () => {
    expect(v(parseState('27'))).toBe('27');
    expect(v(parseState('7'))).toBe('07');
    expect(v(parseState('maharashtra'))).toBe('27');
    expect(v(parseState('Tamil Nadu'))).toBe('33');
    expect(v(parseState('27 - Maharashtra'))).toBe('27');
    expect(v(parseState('Atlantis'))).toMatch(/^ERR/);
  });
});

describe('CSV', () => {
  it('reads quoted cells with commas, quotes and line breaks, a BOM, and Excel blank lines', () => {
    const p = parseCsv('\ufeffName,Notes\r\n"Acme, Ltd","He said ""hi""\nthen left"\r\n,\r\nBeta,\r\n', limits);
    expect(p.headers).toEqual(['Name', 'Notes']);
    expect(p.rows).toEqual([['Acme, Ltd', 'He said "hi"\nthen left'], ['Beta', '']]);
  });

  it('finds a semicolon or tab delimiter and pads short rows', () => {
    expect(parseCsv('a;b;c\n1;2\n', limits).rows).toEqual([['1', '2', '']]);
    expect(parseCsv('a\tb\n"x;y"\tz\n', limits).rows).toEqual([['x;y', 'z']]);
  });

  it('refuses broken or oversized files with a reason', () => {
    expect(() => parseCsv('a,b\n"open,1\n', limits)).toThrow(/never ends/);
    expect(() => parseCsv('a,b\n', limits)).toThrow(/no rows/);
    expect(() => parseCsv(`a\n${'x\n'.repeat(102)}`, limits)).toThrow(/more than 100 rows/);
  });

  it('keeps formulas out of spreadsheets and takes them back on import', () => {
    expect(safeText('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(safeText('+91 98200 00000')).toBe(`'+91 98200 00000`);
    expect(safeText('Acme')).toBe('Acme');
    expect(unsafeText(`'+91 98200 00000`)).toBe('+91 98200 00000');
    expect(unsafeText(`'quoted`)).toBe(`'quoted`);
    expect(csvLine(['a,b', 'c"d', 'e'])).toBe('"a,b","c""d",e\r\n');
  });
});

describe('column mapping', () => {
  it('matches columns to fields by label or name, ignoring case and punctuation', () => {
    const cols = [
      { key: 'recordNo', label: 'Record ID', importable: false, matchable: true },
      { key: 'lastName', label: 'Last name', importable: true, matchable: true },
      { key: 'email', label: 'Email', importable: true, matchable: true },
      { key: 'customFields.region', label: 'Region', importable: true, matchable: false },
    ];
    expect(suggestMapping(['Record ID', 'LAST NAME', 'E-mail', 'Region', 'Unknown', 'email'], cols))
      .toEqual({ 0: 'recordNo', 1: 'lastName', 2: 'email', 3: 'customFields.region' });
  });
});
