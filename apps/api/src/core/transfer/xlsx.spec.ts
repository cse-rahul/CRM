import { strToU8, zipSync } from 'fflate';
import { buildXlsx } from '../../../test/xlsx-fixture';
import { cleanNumber, columnIndex, isDateFormat, readXlsx, serialToIso, xmlText } from './xlsx';

const limits = { maxRows: 100, maxColumns: 10, maxCell: 1000 };

describe('Excel (.xlsx) import reader', () => {
  it('reads the first sheet as a table: text, numbers, booleans, dates and formula results', () => {
    const file = buildXlsx([
      ['Account Name', 'Revenue', 'Active', 'Since', 'Met at', 'Code', 'Notes'],
      ['Acme & Sons <India>', 1250.0000000000002, true, { date: 45658 }, { dateTime: 45658.6041666667 }, { formula: 'A2&"-1"', text: 'ACME-1' }, { inline: 'line one\nline two' }],
      ['Beta', 0.1 + 0.2, false, null, null, null, null],
    ]);
    const t = readXlsx(file, limits);
    expect(t.headers).toEqual(['Account Name', 'Revenue', 'Active', 'Since', 'Met at', 'Code', 'Notes']);
    expect(t.rows).toEqual([
      ['Acme & Sons <India>', '1250', 'TRUE', '2025-01-01', '2025-01-01 14:30', 'ACME-1', 'line one\nline two'],
      ['Beta', '0.3', 'FALSE', '', '', '', ''],
    ]);
    expect(t.sheet).toBe('Sheet1');
  });

  it('skips hidden sheets, leading blank rows and empty rows, and pads short rows', () => {
    const file = buildXlsx([['Name', 'City'], ['Only name'], [null, null], ['Gamma', 'Pune']], { hiddenFirst: true, sheetName: 'Data', rowNumbers: [3, 4, 6, 9] });
    const t = readXlsx(file, limits);
    expect(t.sheet).toBe('Data');
    expect(t.rows).toEqual([['Only name', ''], ['Gamma', 'Pune']]);
  });

  it('refuses old .xls, password-protected and broken files, and enforces limits', () => {
    expect(() => readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), limits)).toThrow(/old \.xls file or a password-protected/);
    expect(() => readXlsx(strToU8('Name,City\nA,B\n'), limits)).toThrow(/not an Excel \.xlsx file/);
    expect(() => readXlsx(zipSync({ 'hello.txt': strToU8('hi') }), limits)).toThrow(/no workbook/);
    expect(() => readXlsx(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), limits)).toThrow(/could not be opened/);
    const many = buildXlsx([['Name'], ...Array.from({ length: 102 }, (_, i) => [`R${i}`])]);
    expect(() => readXlsx(many, limits)).toThrow(/more than 100 rows/);
    expect(() => readXlsx(buildXlsx([Array.from({ length: 11 }, (_, i) => `C${i}`)]), limits)).toThrow(/more than 10 columns/);
    expect(() => readXlsx(buildXlsx([['Name']]), limits)).toThrow(/no rows/);
  });

  it('helpers: column letters, date formats, serials, numbers and XML text', () => {
    expect([columnIndex('A1'), columnIndex('Z9'), columnIndex('AA1'), columnIndex('BC12')]).toEqual([0, 25, 26, 54]);
    expect(isDateFormat('dd/mm/yyyy')).toBe(true);
    expect(isDateFormat('[$-409]mmm d, yyyy;@')).toBe(true);
    expect(isDateFormat('h:mm AM/PM')).toBe(true);
    expect(isDateFormat('#,##0.00')).toBe(false);
    expect(isDateFormat('"Day "0')).toBe(false);
    expect(isDateFormat('[Red]0.00')).toBe(false);
    expect(serialToIso(45658, false)).toBe('2025-01-01');
    expect(serialToIso(44196, true)).toBe('2025-01-01');
    expect(cleanNumber('1E-3')).toBe('0.001');
    expect(cleanNumber('9876543210')).toBe('9876543210');
    expect(xmlText('a &amp; b &#8377; &#x20B9; _x000D_')).toBe('a & b ₹ ₹ \r');
  });
});
