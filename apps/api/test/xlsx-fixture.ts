import { strToU8, zipSync } from 'fflate';

/** A cell for buildXlsx: text, a number, TRUE/FALSE, a date (Excel serial shown as a date), or a formula's cached text. */
export type FixtureCell = string | number | boolean | null | { date: number } | { dateTime: number } | { formula: string; text: string } | { inline: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/**
 * A minimal .xlsx as Excel writes it: shared strings, a styles part with a built-in date format (14) and a custom
 * date-time format, and the sheet a relationship points at. `rowNumbers` places rows on given sheet lines (gaps allowed).
 */
export function buildXlsx(rows: FixtureCell[][], opts: { sheetName?: string; hiddenFirst?: boolean; rowNumbers?: number[] } = {}): Buffer {
  const shared: string[] = [];
  const sst = (s: string) => { let i = shared.indexOf(s); if (i < 0) { i = shared.length; shared.push(s); } return i; };
  const body = rows.map((cells, r) => {
    const rowNo = opts.rowNumbers?.[r] ?? r + 1;
    const xml = cells.map((c, i) => {
      const ref = `${col(i)}${rowNo}`;
      if (c === null) return '';
      if (typeof c === 'string') return `<c r="${ref}" t="s"><v>${sst(c)}</v></c>`;
      if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
      if (typeof c === 'boolean') return `<c r="${ref}" t="b"><v>${c ? 1 : 0}</v></c>`;
      if ('date' in c) return `<c r="${ref}" s="1"><v>${c.date}</v></c>`;
      if ('dateTime' in c) return `<c r="${ref}" s="2"><v>${c.dateTime}</v></c>`;
      if ('inline' in c) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(c.inline)}</t></is></c>`;
      return `<c r="${ref}" t="str"><f>${esc(c.formula)}</f><v>${esc(c.text)}</v></c>`;
    }).join('');
    return `<row r="${rowNo}">${xml}</row>`;
  }).join('');
  const sheets = opts.hiddenFirst
    ? '<sheet name="Lists" sheetId="1" state="hidden" r:id="rId9"/><sheet name="' + esc(opts.sheetName ?? 'Data') + '" sheetId="2" r:id="rId1"/>'
    : `<sheet name="${esc(opts.sheetName ?? 'Sheet1')}" sheetId="1" r:id="rId1"/>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr/><sheets>${sheets}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet9.xml"/></Relationships>'),
    'xl/styles.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`),
    'xl/worksheets/sheet9.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>'),
  };
  files['xl/sharedStrings.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`);
  return Buffer.from(zipSync(files));
}
