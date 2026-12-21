import { describe, expect, it } from 'vitest';
import { exportPath } from '@/components/records/Transfer';
import { decodeCsv, missingRequired, templateCsv, type ImportColumn } from './ImportPage';

const col = (key: string, label: string, extra: Partial<ImportColumn> = {}): ImportColumn => ({
  key, label, type: 'text', required: false, importable: true, matchable: false, ...extra,
});
const COLUMNS = [
  col('recordNo', 'Record ID', { importable: false, matchable: true }),
  col('company', 'Company'),
  col('lastName', 'Last name', { required: true }),
  col('customFields.notes', 'Notes, "internal"'),
];

describe('import helpers', () => {
  it('reads UTF-8, and falls back to Windows-1252 for files Excel saved the old way', () => {
    expect(decodeCsv(new TextEncoder().encode('Name\nजय ₹').buffer as ArrayBuffer)).toBe('Name\nजय ₹');
    expect(decodeCsv(new Uint8Array([0x4e, 0x61, 0x6d, 0xe9]).buffer)).toBe('Namé');
  });

  it('makes a template of the importable fields, mandatory ones first', () => {
    expect(templateCsv(COLUMNS)).toBe('\ufeffLast name,Company,"Notes, ""internal"""\r\n');
  });

  it('lists mandatory fields with no column, except when only updating', () => {
    expect(missingRequired(COLUMNS, { 0: 'company' }, 'CREATE').map((c) => c.key)).toEqual(['lastName']);
    expect(missingRequired(COLUMNS, { 0: 'company', 1: 'lastName' }, 'UPSERT')).toEqual([]);
    expect(missingRequired(COLUMNS, { 0: 'company' }, 'UPDATE')).toEqual([]);
  });

  it('exports with the list filters, sort and columns', () => {
    expect(exportPath({ module: 'LEAD' }, { conditions: [] })).toBe('/exports/LEAD');
    const path = exportPath({ module: 'LEAD' }, { conditions: [{ field: 'leadStatus', op: 'eq', value: 'New' }], sort: '-createdAt', columns: ['name', 'email'] });
    const q = new URLSearchParams(path.split('?')[1]);
    expect(JSON.parse(q.get('filter')!)).toEqual([{ field: 'leadStatus', op: 'eq', value: 'New' }]);
    expect(q.get('sort')).toBe('-createdAt');
    expect(q.get('columns')).toBe('name,email');
  });
});
