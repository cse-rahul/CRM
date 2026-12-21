/**
 * CSV in and out, RFC 4180: quoted cells may hold the delimiter, quotes ("") and line breaks. Reading strips a
 * byte-order mark and finds the delimiter (comma, semicolon as European Excel writes, or tab); writing starts with
 * a BOM so Excel opens UTF-8 (₹, Hindi names) correctly.
 */

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  delimiter: string;
}

export class CsvError extends Error {}

/** The delimiter that splits the first line into the most columns, outside quotes. */
export function sniffDelimiter(text: string): string {
  const firstLine: string[] = [];
  let inQuotes = false;
  for (const ch of text.slice(0, 64 * 1024)) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === '\n' || ch === '\r')) break;
    firstLine.push(inQuotes ? '' : ch);
  }
  const line = firstLine.join('');
  let best = ',';
  let most = 0;
  for (const d of [',', ';', '\t', '|']) {
    const n = line.split(d).length - 1;
    if (n > most) { most = n; best = d; }
  }
  return best;
}

export function parseCsv(input: string, limits: { maxRows: number; maxColumns: number; maxCell: number }): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = sniffDelimiter(text);
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;
  const pushCell = () => {
    if (cell.length > limits.maxCell) throw new CsvError(`Line ${records.length + 1} has a cell longer than ${limits.maxCell} characters`);
    row.push(cell);
    cell = '';
    if (row.length > limits.maxColumns) throw new CsvError(`The file has more than ${limits.maxColumns} columns`);
  };
  const pushRow = () => {
    pushCell();
    // Skip lines that are empty or only delimiters (Excel leaves these at the end).
    if (row.some((c) => c.trim() !== '')) {
      records.push(row);
      if (records.length > limits.maxRows + 1) throw new CsvError(`The file has more than ${limits.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files`);
    }
    row = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell.trim() === '') { cell = ''; inQuotes = true; i++; continue; }
    if (ch === delimiter) { pushCell(); i++; continue; }
    if (ch === '\r' || ch === '\n') {
      pushRow();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    cell += ch;
    i++;
  }
  if (inQuotes) throw new CsvError(`A quoted cell that starts on line ${records.length + 1} never ends: check for a missing "`);
  if (cell !== '' || row.length) pushRow();
  return { ...tableFrom(records), delimiter };
}

/** The first record names the columns; every row is cut or padded to that width. Shared by CSV and Excel files. */
export function tableFrom(records: string[][]): { headers: string[]; rows: string[][] } {
  if (!records.length) throw new CsvError('The file is empty');
  const headers = records[0]!.map((h) => h.trim());
  if (headers.every((h) => !h)) throw new CsvError('The first line must name the columns');
  // Columns past the last named one are dropped (Excel often has stray cells far to the right).
  let width = headers.length;
  while (width > 0 && !headers[width - 1]) width--;
  const named = headers.slice(0, width);
  const rows = records.slice(1).map((r) => (r.length >= width ? r.slice(0, width) : [...r, ...Array<string>(width - r.length).fill('')]))
    .filter((r) => r.some((c) => c.trim() !== ''));
  if (!rows.length) throw new CsvError('The file has column names but no rows');
  return { headers: named, rows };
}

/**
 * A cell that starts with = + - @ (or a tab or carriage return) is a formula to Excel and Sheets ("CSV injection").
 * Text cells like that get a leading apostrophe, which spreadsheets show as plain text; numbers are left alone.
 */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Undo safeText on the way back in: an apostrophe before a formula character came from an export. */
export function unsafeText(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

export function csvCell(value: string): string {
  return /[",\r\n;\t]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function csvLine(cells: string[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

export const BOM = '\ufeff';
