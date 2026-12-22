import { moduleDef } from '../records/module-def';
import type { TransferColumn } from './columns';
import { buildWorkbook, columnName, STYLE } from './xlsx-write';

/** Rows of a template that get the picklist dropdowns. */
export const TEMPLATE_ROWS = 2000;

/** The importable columns, mandatory ones first: the order both templates (CSV and Excel) use. */
export const templateColumns = (cols: TransferColumn[]) =>
  cols.filter((c) => c.importable).sort((a, b) => Number(b.required) - Number(a.required));

/** What a person types into a column, in plain words. */
export function columnHint(c: TransferColumn): string {
  if (c.options?.length) {
    const list = c.options.join(', ');
    const many = c.type === 'MULTI_PICKLIST' ? 'One or more of, separated by ";": ' : 'One of: ';
    return `${many}${list.length > 400 ? `${list.slice(0, 400)}…` : list}`;
  }
  if (c.lookup === 'USER') return 'The email or name of a user';
  if (c.lookup) {
    const target = moduleDef(c.lookup as never);
    const noun = (target?.label ?? c.lookup.replace(/_/g, ' ')).toLowerCase();
    return `The name or Record ID of ${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun} that already exists`;
  }
  switch (c.type) {
    case 'date': case 'DATE': return 'A date: 31-Mar-2027, 31/03/2027 or 2027-03-31';
    case 'datetime': case 'DATETIME': return 'A date and time: 31-Mar-2027 14:30';
    case 'boolean': case 'BOOLEAN': return 'Yes or No';
    case 'currency': case 'CURRENCY': return 'An amount in rupees: 125000 or ₹1,25,000';
    case 'integer': case 'NUMBER': case 'quantity': return 'A whole number';
    case 'DECIMAL': return 'A number';
    case 'percent': return 'A percentage: 18 or 18%';
    case 'email': case 'EMAIL': return 'An email address';
    case 'phone': case 'PHONE': return 'A phone number: +91 98200 11111';
    case 'url': case 'URL': return 'A web address: www.example.com or https://example.com';
    case 'gstin': return '15-character GSTIN: 27AAPFU0939F1ZV';
    case 'pan': return '10-character PAN: AAPFU0939F';
    case 'state': return 'An Indian state or union territory: Maharashtra';
    case 'textarea': case 'TEXTAREA': return 'Text; line breaks are kept';
    default: return 'Text';
  }
}

/**
 * The Excel import template of a module: a sheet with the columns to fill (mandatory ones first, shaded), dropdowns
 * for picklists and Yes/No fields, dates formatted as dates; an Instructions sheet; and a hidden sheet holding the
 * dropdown values. The importer reads the first visible sheet, so the file comes straight back in once filled.
 */
export function templateWorkbook(plural: string, all: TransferColumn[]): Buffer {
  const cols = templateColumns(all);
  const lists = cols.map((c) => (c.options?.length && c.type !== 'MULTI_PICKLIST' ? [...c.options]
    : c.type === 'boolean' || c.type === 'BOOLEAN' ? ['Yes', 'No'] : undefined));
  const listCols: { col: number; values: string[] }[] = [];
  lists.forEach((v, i) => { if (v) listCols.push({ col: i, values: v }); });

  return buildWorkbook((w) => {
    const data = w.sheet({
      name: plural,
      freezeHeader: true,
      widths: cols.map((c) => Math.max(14, Math.min(36, c.label.length + 6))),
      columnStyles: cols.map((c) => (c.type === 'date' || c.type === 'DATE' ? STYLE.date
        : c.type === 'datetime' || c.type === 'DATETIME' ? STYLE.dateTime : undefined)),
      validations: listCols.map((l, k) => ({
        column: l.col, rows: TEMPLATE_ROWS, source: `Lists!$${columnName(k)}$2:$${columnName(k)}$${l.values.length + 1}`,
      })),
    });
    data.row(cols.map((c) => c.label), (i) => (cols[i]!.required ? STYLE.headerRequired : STYLE.header));

    const help = w.sheet({ name: 'Instructions', widths: [34, 12, 80] });
    help.row([`How to fill this ${plural.toLowerCase()} template`], STYLE.bold);
    help.row(['Fill one record per row on the first sheet, under the column names. Keep the names in the first row as they are.']);
    help.row(['Shaded columns are mandatory. Leave a cell empty to skip it. Drop the file on the Import page when done.']);
    help.row([]);
    help.row(['Column', 'Mandatory', 'What to enter'], STYLE.header);
    for (const c of cols) help.row([c.label, c.required ? 'Yes' : '', columnHint(c)], (i) => (i === 2 ? STYLE.wrap : undefined));

    if (listCols.length) {
      const sheet = w.sheet({ name: 'Lists', hidden: true });
      const height = Math.max(...listCols.map((l) => l.values.length));
      sheet.row(listCols.map((l) => cols[l.col]!.label), STYLE.bold);
      for (let r = 0; r < height; r++) sheet.row(listCols.map((l) => l.values[r] ?? null));
    }
  });
}
