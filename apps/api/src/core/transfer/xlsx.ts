import { unzipSync, type UnzipFileInfo } from 'fflate';
import { CsvError, tableFrom } from './csv';

/**
 * Excel workbooks (.xlsx) → the same table a CSV gives: the first worksheet, its first row naming the columns.
 * An .xlsx file is a zip of XML parts; only the parts needed are unzipped, each with a size cap, so a "zip bomb"
 * cannot exhaust memory. Cells come out as the text an import reads: shared and inline strings, numbers without
 * float noise, TRUE/FALSE, formula results, and date-formatted numbers as ISO dates (2027-03-31, or
 * 2027-03-31 14:30 with a time), which the importer reads the same whatever date order is chosen.
 */

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Largest single part to unzip (a 50,000-row sheet is far smaller). */
const MAX_PART = 120 * 1024 * 1024;

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0]; // old .xls, and password-protected .xlsx

export const isZip = (b: Uint8Array) => ZIP.every((v, i) => b[i] === v);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? '';
  }).replace(/_x([0-9A-F]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))); // Excel's escape for control characters
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? xmlText(m[1]!) : undefined;
};

/** All <t> text inside a fragment (rich text runs joined), leaving out phonetic hints. */
const textOf = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)]
  .map((m) => xmlText(m[1] ?? '')).join('');

/** "BC12" → 54 (0-based column). */
export function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** Whether a number format shows a date or time: day, month-with-year, year or hour codes outside quotes and brackets. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').split(';')[0]!.toLowerCase();
  return /[dyh]/.test(bare) || /(^|[^a-z])s{1,2}([^a-z]|$)/.test(bare) && /m/.test(bare);
}

/** Excel serial day (and fraction) → ISO date, with the time when there is one. */
export function serialToIso(serial: number, date1904: boolean): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86_400_000) + Date.UTC(1899, 11, 30);
  const iso = new Date(ms).toISOString();
  const time = iso.slice(11, 16);
  return time === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/** 1250.0000000000002 → "1250": Excel keeps 15 significant digits. */
export function cleanNumber(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(Number(n.toPrecision(15)));
}

function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Record<string, string> {
  let out: Record<string, Uint8Array>;
  try {
    out = unzipSync(bytes, {
      filter: (f: UnzipFileInfo) => {
        if (!wanted(f.name)) return false;
        if (f.originalSize > MAX_PART) throw new CsvError('The workbook is too large to read. Save the sheet as CSV, or split it');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof CsvError) throw e;
    throw new CsvError('This Excel file could not be opened. Save it again as .xlsx (or CSV) and try again');
  }
  const dec = new TextDecoder('utf-8');
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, dec.decode(v)]));
}

export function readXlsx(input: Uint8Array, limits: { maxRows: number; maxColumns: number; maxCell: number }): { headers: string[]; rows: string[][]; sheet: string } {
  if (OLE.every((v, i) => input[i] === v)) {
    throw new CsvError('This is an old .xls file or a password-protected workbook. Remove the password and save it as .xlsx or CSV');
  }
  if (!isZip(input)) throw new CsvError('This is not an Excel .xlsx file. Save it as .xlsx or CSV');

  const meta = unzip(input, (n) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml'].includes(n));
  const workbook = meta['xl/workbook.xml'];
  if (!workbook) throw new CsvError('This .xlsx file has no workbook in it');
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbook);

  // The first worksheet (in tab order) that is not hidden.
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: attr(m[0], 'name') ?? 'Sheet1', rid: attr(m[0], 'r:id') ?? attr(m[0], 'id'), hidden: /state="(hidden|veryHidden)"/.test(m[0]),
  }));
  const sheet = sheets.find((s) => !s.hidden) ?? sheets[0];
  if (!sheet) throw new CsvError('The workbook has no sheets');
  const rels = meta['xl/_rels/workbook.xml.rels'] ?? '';
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => attr(r, 'Id') === sheet.rid);
  let target = (rel && attr(rel, 'Target')) || 'worksheets/sheet1.xml';
  target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  const sheetXml = unzip(input, (n) => n === target)[target];
  if (!sheetXml) throw new CsvError(`The sheet "${sheet.name}" could not be read`);

  const shared = [...(meta['xl/sharedStrings.xml'] ?? '').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] ?? ''));
  const styles = meta['xl/styles.xml'] ?? '';
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') ?? '']));
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  const dateStyle = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    return BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!));
  });

  const records: string[][] = [];
  let lastRow = 0;
  for (const rm of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(attr(rm[0], 'r') ?? lastRow + 1);
    // Rows Excel leaves out (empty) still count as lines, so line numbers match the sheet; leading ones are skipped.
    if (records.length) for (let k = lastRow + 1; k < rowNo; k++) records.push([]);
    lastRow = rowNo;
    const cells: string[] = [];
    let col = -1;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const head = cm[1]!;
      const ref = attr(` ${head}`, 'r');
      col = ref ? columnIndex(ref) : col + 1;
      if (col >= limits.maxColumns) throw new CsvError(`The sheet has more than ${limits.maxColumns} columns`);
      const body = cm[2] ?? '';
      const type = attr(` ${head}`, 't') ?? 'n';
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = '';
      if (type === 's') value = raw !== undefined ? shared[Number(raw)] ?? '' : '';
      else if (type === 'inlineStr') value = textOf(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (type === 'b') value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '';
      else if (type === 'e') value = '';
      else if (type === 'str' || type === 'd') value = raw !== undefined ? xmlText(raw) : '';
      else if (raw !== undefined) {
        const s = Number(attr(` ${head}`, 's') ?? 0);
        value = dateStyle[s] && Number.isFinite(Number(raw)) ? serialToIso(Number(raw), date1904) : cleanNumber(raw);
      }
      if (value.length > limits.maxCell) throw new CsvError(`Row ${rowNo} has a cell longer than ${limits.maxCell} characters`);
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    if (!records.length && cells.every((c) => !c.trim())) continue;
    records.push(cells);
    if (records.length > limits.maxRows + 1) throw new CsvError(`The sheet has more than ${limits.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files`);
  }
  return { ...tableFrom(records), sheet: sheet.name };
}
