import { strToU8, Zip, ZipDeflate } from 'fflate';

/**
 * Writing Excel workbooks (.xlsx) without a library: a workbook is a zip of a few XML parts. Sheets are streamed
 * row by row through deflate, so an export of 100,000 records never sits in memory whole. Text is written as
 * inline strings (never a formula, so a cell starting with "=" stays text), numbers as numbers, and dates as
 * Excel dates in Indian time with a 31-Mar-2027 format, which the importer reads back as the same values.
 */

/** A cell: text, a number, a date (2027-03-31) or a date and time (2027-03-31 14:05, already in Indian time). */
export type XCell = string | number | { date: string } | { dateTime: string } | null | undefined;

export interface SheetOptions {
  name: string;
  /** Column widths in characters. */
  widths?: number[];
  /** Freeze the first row. */
  freezeHeader?: boolean;
  /** Filter buttons on the header row. */
  autoFilter?: boolean;
  hidden?: boolean;
  /** Default style per column (STYLE.date for a date column of a template). */
  columnStyles?: (number | undefined)[];
  /** Dropdowns: a column (0-based) whose cells in rows 2..rows+1 take a value from a range such as Lists!$A$2:$A$9. */
  validations?: { column: number; rows: number; source: string; prompt?: string }[];
}

/** Cell styles (indexes into cellXfs below). */
export const STYLE = { plain: 0, date: 1, dateTime: 2, header: 3, headerRequired: 4, bold: 5, wrap: 6 } as const;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/><numFmt numFmtId="165" formatCode="dd\\-mmm\\-yyyy\\ hh:mm"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FF3730A3"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE0E7FF"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const MAX_CELL = 32_767;

/** "A", …, "Z", "AA": the column letters of a 0-based index. */
export function columnName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * Text as XML: &, <, > and quotes escaped; characters XML cannot hold written as Excel's _xHHHH_ escape, and a
 * literal "_x0041_" protected the same way, so the reader gives back exactly what was written.
 */
export function xmlEscape(s: string): string {
  return s
    .replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

/** 2027-03-31 or 2027-03-31 14:05 (a wall-clock time) → Excel's serial day number. */
export function isoToSerial(iso: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return undefined;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  if (Number.isNaN(ms)) return undefined;
  return Math.round((ms / 86_400_000 + 25_569) * 1e6) / 1e6;
}

export function cellXml(ref: string, v: XCell, style?: number): string {
  const s = style ? ` s="${style}"` : '';
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : '';
  if (typeof v === 'object') {
    const isDate = 'date' in v;
    const serial = isoToSerial(isDate ? v.date : v.dateTime);
    if (serial === undefined) return cellXml(ref, isDate ? v.date : v.dateTime, style);
    return `<c r="${ref}" s="${isDate ? STYLE.date : STYLE.dateTime}"><v>${serial}</v></c>`;
  }
  const text = v.length > MAX_CELL ? v.slice(0, MAX_CELL) : v;
  return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Sheet names: at most 31 characters, none of : \ / ? * [ ]. */
export const sheetName = (s: string) => s.replace(/[:\\/?*[\]]/g, ' ').trim().slice(0, 31) || 'Sheet1';

/** One worksheet being written: rows go in order, then end(). */
export class SheetWriter {
  private rowNo = 0;
  private cols = 0;
  private open = true;

  constructor(private readonly file: ZipDeflate, readonly options: SheetOptions) {
    const o = options;
    const views = o.freezeHeader
      ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
      : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
    const n = Math.max(o.widths?.length ?? 0, o.columnStyles?.length ?? 0);
    const cols = n ? `<cols>${Array.from({ length: n }, (_, i) => {
      const w = Math.min(60, Math.max(8, o.widths?.[i] ?? 12));
      const st = o.columnStyles?.[i];
      return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${st ? ` style="${st}"` : ''}/>`;
    }).join('')}</cols>` : '';
    this.write(`${XML}<worksheet ${NS}>${views}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>`);
  }

  private write(s: string, final = false) {
    this.file.push(strToU8(s), final);
  }

  row(cells: XCell[], style?: number | ((i: number) => number | undefined)): void {
    const r = ++this.rowNo;
    this.cols = Math.max(this.cols, cells.length);
    const xml = cells.map((c, i) => cellXml(`${columnName(i)}${r}`, c, typeof style === 'function' ? style(i) : style)).join('');
    this.write(`<row r="${r}">${xml}</row>`);
  }

  get rows(): number {
    return this.rowNo;
  }

  /** The range the filter covers, A1:X<last row>, when there is one. */
  get filterRange(): string | undefined {
    return this.options.autoFilter && this.cols ? `$A$1:$${columnName(this.cols - 1)}$${Math.max(1, this.rowNo)}` : undefined;
  }

  end(): void {
    if (!this.open) return;
    this.open = false;
    let tail = '</sheetData>';
    const f = this.filterRange;
    if (f) tail += `<autoFilter ref="${f.replace(/\$/g, '')}"/>`;
    const v = this.options.validations ?? [];
    if (v.length) {
      tail += `<dataValidations count="${v.length}">${v.map((d) => {
        const col = columnName(d.column);
        const prompt = d.prompt ? ` showInputMessage="1" prompt="${xmlEscape(d.prompt.slice(0, 255))}"` : '';
        return `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorStyle="warning" errorTitle="Not in the list" error="Choose a value from the list, or leave it empty."${prompt} sqref="${col}2:${col}${d.rows + 1}"><formula1>${xmlEscape(d.source)}</formula1></dataValidation>`;
      }).join('')}</dataValidations>`;
    }
    tail += '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
    this.write(tail, true);
  }
}

/**
 * A workbook written to `out` as it is made. Add sheets in tab order and finish each before the next; finish()
 * writes the workbook parts. `out` gets every chunk of the file, then is called with final = true.
 */
export class XlsxWriter {
  private readonly zip: Zip;
  private readonly sheets: SheetWriter[] = [];
  private failed: Error | undefined;

  constructor(out: (chunk: Uint8Array, final: boolean) => void) {
    this.zip = new Zip((err, data, final) => {
      if (err) { this.failed = err; return; }
      out(data, final);
    });
  }

  sheet(options: SheetOptions): SheetWriter {
    this.sheets.at(-1)?.end();
    const file = new ZipDeflate(`xl/worksheets/sheet${this.sheets.length + 1}.xml`, { level: 6 });
    this.zip.add(file);
    const s = new SheetWriter(file, { ...options, name: sheetName(options.name) });
    this.sheets.push(s);
    return s;
  }

  private part(name: string, xml: string) {
    const f = new ZipDeflate(name, { level: 6 });
    this.zip.add(f);
    f.push(strToU8(xml), true);
  }

  finish(): void {
    if (!this.sheets.length) this.sheet({ name: 'Sheet1' });
    this.sheets.at(-1)!.end();
    const sheets = this.sheets;
    const names = new Set<string>();
    const unique = sheets.map((s) => {
      let n = s.options.name;
      for (let i = 2; names.has(n.toLowerCase()); i++) n = `${s.options.name.slice(0, 28)} ${i}`;
      names.add(n.toLowerCase());
      return n;
    });
    const quoted = (n: string) => `'${n.replace(/'/g, "''")}'`;
    const defined = sheets.map((s, i) => (s.filterRange
      ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xmlEscape(`${quoted(unique[i]!)}!${s.filterRange}`)}</definedName>`
      : '')).join('');
    const firstVisible = Math.max(0, sheets.findIndex((s) => !s.options.hidden));
    this.part('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
    this.part('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    this.part('xl/workbook.xml', `${XML}<workbook ${NS}><bookViews><workbookView activeTab="${firstVisible}" firstSheet="${firstVisible}"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(unique[i]!)}" sheetId="${i + 1}"${s.options.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')}</sheets>${defined ? `<definedNames>${defined}</definedNames>` : ''}</workbook>`);
    this.part('xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    this.part('xl/styles.xml', STYLES);
    this.zip.end();
    if (this.failed) throw this.failed;
  }
}

/** A whole workbook in memory (small files: templates, tests). */
export function buildWorkbook(make: (w: XlsxWriter) => void): Buffer {
  const chunks: Uint8Array[] = [];
  const w = new XlsxWriter((c) => chunks.push(c));
  make(w);
  w.finish();
  return Buffer.concat(chunks);
}
