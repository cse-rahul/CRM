import { amountInWords } from '@crm/money';
import PDFDocument from 'pdfkit';
import { periodWord } from '../licences/schedule';
import { COLUMN_WIDTHS, fill, standardTemplate, type ColumnKey, type PrintModule, type TemplateConfig } from './print-template-config';

/** What a quote looked like when a version was saved: enough to print it again without reading anything else. */
export interface QuoteSnapshot {
  revision: number;
  generatedAt: string;
  quote: {
    id: string; number: string | null; subject: string; quoteDate: string | null; validUntil: string | null; status: string | null;
    category: string | null; subscriptionStart: string | null; subscriptionEnd: string | null;
    customerGstin: string | null; placeOfSupply: string | null; taxMode: string | null;
    billingAddress: Address | null; shippingAddress: Address | null;
    /** Whose name goes with each address: Account (default) or End customer. */
    billTo?: string | null; shipTo?: string | null;
    subTotal: string; discountTotal: string; taxableTotal: string; cgstTotal: string; sgstTotal: string; igstTotal: string; grandTotal: string;
    terms: string | null; notes: string | null;
  };
  account: { id: string; name: string } | null;
  /** Who the goods or licences are for, when billed to another company; the Microsoft tenant they go on. */
  endCustomer?: { id: string; name: string } | null;
  cloudTenant?: { primaryDomain: string; directoryId: string | null } | null;
  entity: { legalName: string; gstin: string; address: string } | null;
  lines: {
    description: string; hsnSac: string | null; quantity: string; unit: string | null; unitPrice: string; discountPercent: string;
    taxRate: string; taxable: string; total: string; billingTerm: string | null; serviceStart: string | null; termEnd: string | null;
    snapshot: Record<string, unknown> | null;
    coverageType?: string | null; coverageStart?: string | null; coverageEnd?: string | null;
  }[];
  /** Merge field values when it was printed ({{Account.name}}, …), so a saved version prints the same again. */
  merge?: Record<string, string>;
  /** The template it was printed with; none: the standard layout. */
  template?: { id: string | null; name: string; config: TemplateConfig } | null;
}
interface Address { line1?: string; line2?: string; city?: string; stateCode?: string; pincode?: string }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const day = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}` : '');
/** Indian digit grouping without relying on the runtime's locale data: 1,70,95,890.00 */
export function rupees(v: string | number): string {
  const [int, dec = '00'] = Number(v).toFixed(2).split('.');
  const neg = int!.startsWith('-');
  const digits = neg ? int!.slice(1) : int!;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rs. ${rest ? `${rest},${last3}` : last3}.${dec}`;
}
export const addressText = (a: Address | null | undefined) => (a ? [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '');

/** What a render needs beyond the snapshot: the company logo (PNG or JPEG). */
export interface RenderExtras { logo?: { data: Buffer; mimeType: string } | null }

/** Render a quote version as an A4 PDF (pure JavaScript, built-in fonts). */
export function renderQuotePdf(s: QuoteSnapshot, extras: RenderExtras = {}): Promise<Buffer> {
  return renderDocumentPdf(s, 'QUOTE', extras);
}

/** Every invoice prints as a PROFORMA INVOICE by default, marked as not a tax invoice (tax invoices come from the accounts software). */
export function renderInvoicePdf(s: QuoteSnapshot, extras: RenderExtras = {}): Promise<Buffer> {
  return renderDocumentPdf(s, 'INVOICE', extras);
}

export function renderSalesOrderPdf(s: QuoteSnapshot, extras: RenderExtras = {}): Promise<Buffer> {
  return renderDocumentPdf(s, 'SALES_ORDER', extras);
}

/** Merge values the snapshot itself knows: enough for versions saved before merge fields existed. */
export function snapshotMerge(s: QuoteSnapshot, module: PrintModule): Record<string, string> {
  const q = s.quote;
  const dateKey = module === 'QUOTE' ? 'quoteDate' : module === 'INVOICE' ? 'invoiceDate' : 'orderDate';
  const untilKey = module === 'QUOTE' ? 'validUntil' : 'dueDate';
  return {
    'Document.number': q.number ?? 'Draft', 'Document.subject': q.subject, [`Document.${dateKey}`]: day(q.quoteDate), [`Document.${untilKey}`]: day(q.validUntil),
    'Document.subscriptionStart': q.subscriptionStart && q.subscriptionEnd ? day(q.subscriptionStart) : '',
    'Document.subscriptionEnd': q.subscriptionStart && q.subscriptionEnd ? day(q.subscriptionEnd) : '',
    'Document.grandTotal': rupees(q.grandTotal), 'Document.terms': q.terms ?? '', 'Document.notes': q.notes ?? '',
    'Totals.amountInWords': amountInWords(q.grandTotal),
    'Account.name': s.account?.name ?? '', 'EndCustomer.name': s.endCustomer?.name ?? '',
    'Company.legalName': s.entity?.legalName ?? '', 'Company.gstin': s.entity?.gstin ?? '', 'Company.address': s.entity?.address ?? '',
    Version: String(s.revision), Today: day(s.generatedAt.slice(0, 10)),
  };
}

const BOLD: Record<TemplateConfig['font'], string> = { Helvetica: 'Helvetica-Bold', 'Times-Roman': 'Times-Bold', Courier: 'Courier-Bold' };

function renderDocumentPdf(s: QuoteSnapshot, module: PrintModule, extras: RenderExtras): Promise<Buffer> {
  const t = s.template?.config ?? standardTemplate(module);
  const merge = { ...snapshotMerge(s, module), ...(s.merge ?? {}) };
  const on = (k: keyof TemplateConfig['sections']) => t.sections[k] !== false;
  const title = fill(t.title, merge) || module;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${title} ${s.quote.number ?? ''}`.trim(), Producer: 'Nimit360' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const regular = t.font;
    const bold = BOLD[t.font];
    const size = t.fontSize;
    const accent = t.accentColor;
    const left = 40;
    const width = doc.page.width - 80;
    const q = s.quote;
    const bottom = () => doc.page.height - 70;
    const label = (txt: string, x: number, y?: number, w?: number) =>
      doc.font(bold).fontSize(size).fillColor('#64748b').text(txt, x, y, w ? { width: w } : undefined);

    // Header: logo and who issues it (left), the document's title and numbers (right).
    let top = 40;
    const logo = on('logo') && extras.logo && /image\/(png|jpeg)/.test(extras.logo.mimeType) ? extras.logo.data : null;
    if (logo) {
      try { doc.image(logo, left, top, { fit: [140, 50] }); top += 58; } catch { /* an unreadable image prints without the logo */ }
    }
    doc.font(bold).fontSize(size + 7).fillColor('#0f172a').text(s.entity?.legalName ?? merge['Org.name'] ?? title, left, top, { width: width * 0.6 });
    doc.font(regular).fontSize(size).fillColor('#475569');
    if (on('companyAddress') && s.entity) doc.text(`GSTIN ${s.entity.gstin}`).text(s.entity.address, { width: width * 0.6 });
    const headerText = fill(t.headerText, merge);
    if (headerText) doc.text(headerText, { width: width * 0.6 });
    const leftEnd = doc.y;
    doc.fillColor(accent).font(bold).fontSize(size + 5).text(title, left + width * 0.6, 40, { width: width * 0.4, align: 'right' });
    doc.font(regular).fontSize(size).fillColor('#0f172a');
    const headerLines = fill(t.headerLines, merge);
    if (headerLines) doc.text(headerLines, { width: width * 0.4, align: 'right' });

    // Customer.
    let y = Math.max(doc.y, leftEnd, 110) + 14;
    doc.moveTo(left, y).lineTo(left + width, y).strokeColor('#e2e8f0').stroke();
    y += 10;
    const partyName = (who: string | null | undefined) => (who === 'End customer' && s.endCustomer ? s.endCustomer.name : s.account?.name ?? '');
    if (on('billTo')) {
      label('BILL TO', left, y);
      doc.font(bold).fontSize(size + 2).fillColor('#0f172a').text(partyName(q.billTo), left, y + size + 3, { width: width * 0.6 });
      doc.font(regular).fontSize(size).fillColor('#334155');
      if (q.customerGstin) doc.text(`GSTIN ${q.customerGstin}`);
      if (q.billingAddress) doc.text(addressText(q.billingAddress), { width: width * 0.6 });
    } else {
      doc.text('', left, y);
    }
    doc.font(regular).fontSize(size).fillColor('#334155');
    if (on('placeOfSupply') && q.placeOfSupply) doc.text(`Place of supply: ${q.placeOfSupply}`, { width: width * 0.6 });
    if (on('endCustomer') && s.endCustomer && q.billTo !== 'End customer') doc.text(`End customer: ${s.endCustomer.name}`, { width: width * 0.6 });
    // Ship to, when it is another party or another address than the bill-to.
    const shipName = partyName(q.shipTo);
    const sameAddress = JSON.stringify(q.shippingAddress ?? null) === JSON.stringify(q.billingAddress ?? null);
    if (on('shipTo') && q.shippingAddress && (shipName !== partyName(q.billTo) || !sameAddress)) {
      doc.moveDown(0.5);
      label('SHIP TO', left, undefined, width * 0.6);
      doc.font(bold).fontSize(size + 1).fillColor('#0f172a').text(shipName, { width: width * 0.6 });
      doc.font(regular).fontSize(size).fillColor('#334155').text(addressText(q.shippingAddress), { width: width * 0.6 });
    }
    if (on('microsoftTenant') && s.cloudTenant) doc.text(`Microsoft tenant: ${s.cloudTenant.primaryDomain}${s.cloudTenant.directoryId ? ` (${s.cloudTenant.directoryId})` : ''}`, { width: width * 0.6 });
    const customerEnd = doc.y;
    if (on('subject')) {
      label('SUBJECT', left + width * 0.62, y);
      doc.font(regular).fontSize(size + 1).fillColor('#0f172a').text(q.subject, left + width * 0.62, y + size + 3, { width: width * 0.38 });
    }
    y = Math.max(doc.y, customerEnd, y + 40) + 14;

    const intro = fill(t.introText, merge);
    if (intro) {
      doc.font(regular).fontSize(size).fillColor('#334155').text(intro, left, y, { width });
      y = doc.y + 10;
    }

    // Lines, in the template's columns. The description takes the width the others leave.
    const fixed = t.columns.filter((c) => c.key !== 'description').reduce((n, c) => n + COLUMN_WIDTHS[c.key], 0);
    const cols = t.columns.map((c) => ({
      ...c, w: c.key === 'description' ? Math.max(120, width - fixed) : COLUMN_WIDTHS[c.key],
      align: (['index', 'description', 'hsnSac', 'unit'] as ColumnKey[]).includes(c.key) ? 'left' as const : 'right' as const,
    }));
    const scale = Math.min(1, width / cols.reduce((n, c) => n + c.w, 0));
    cols.forEach((c) => { c.w *= scale; });
    const cellSize = size - 0.5;
    const row = (cells: string[], header = false) => {
      const font = header ? bold : regular;
      const heights = cells.map((c, i) => doc.font(font).fontSize(cellSize).heightOfString(c, { width: cols[i]!.w - 6 }));
      const h = Math.max(...heights) + 8;
      if (y + h > bottom() - 40) { doc.addPage(); y = 40; }
      if (header) doc.save().rect(left, y, width, h).fillOpacity(0.1).fill(accent).restore();
      let x = left;
      cells.forEach((c, i) => {
        doc.fillColor(header ? accent : '#0f172a').font(font).fontSize(cellSize).text(c, x + 3, y + 4, { width: cols[i]!.w - 6, align: cols[i]!.align });
        x += cols[i]!.w;
      });
      y += h;
      doc.moveTo(left, y).lineTo(left + width, y).strokeColor('#e2e8f0').stroke();
    };
    const plain = (v: string) => rupees(v).replace('Rs. ', '');
    row(cols.map((c) => c.label), true);
    s.lines.forEach((l, i) => {
      let description = l.description;
      if (on('lineDetails')) {
        const sn = l.snapshot as { listPrice?: string; remainingDays?: number; cycleDays?: number } | null;
        const detail = sn?.remainingDays && sn.cycleDays
          ? `\nList ${rupees(sn.listPrice ?? l.unitPrice)} per user per ${periodWord(l.billingTerm)} × ${sn.remainingDays}/${sn.cycleDays} days`
          : l.billingTerm && l.serviceStart ? `\n${l.billingTerm}, ${day(l.serviceStart)}${l.termEnd ? ` to ${day(l.termEnd)}` : ''}` : '';
        const disc = Number(l.discountPercent) && !t.columns.some((c) => c.key === 'discountPercent') ? `\nDiscount ${Number(l.discountPercent)}%` : '';
        // Hardware warranty, AMC or support cover (a licence's term already shows above).
        const cover = l.coverageType && l.coverageType !== 'Subscription' && (l.coverageStart || l.coverageEnd)
          ? `\n${l.coverageType}: ${l.coverageStart ? day(l.coverageStart) : 'from delivery'}${l.coverageEnd ? ` to ${day(l.coverageEnd)}` : ''}` : '';
        description += detail + cover + disc;
      }
      const value: Record<ColumnKey, string> = {
        index: String(i + 1), description, hsnSac: l.hsnSac ?? '', quantity: String(Number(l.quantity)), unit: l.unit ?? '',
        unitPrice: plain(l.unitPrice), discountPercent: Number(l.discountPercent) ? `${Number(l.discountPercent)}` : '', taxRate: String(Number(l.taxRate)),
        taxable: plain(l.taxable), taxAmount: plain(String(Number(l.total) - Number(l.taxable))), total: plain(l.total),
      };
      row(cols.map((c) => value[c.key]));
    });

    // Totals.
    y += 10;
    const total = (name: string, v: string, strong = false) => {
      if (y > bottom() - 20) { doc.addPage(); y = 40; }
      doc.font(strong ? bold : regular).fontSize(strong ? size + 2 : size).fillColor(strong ? accent : '#0f172a')
        .text(name, left + width - 260, y, { width: 150, align: 'right' }).text(rupees(v), left + width - 105, y, { width: 105, align: 'right' });
      y += strong ? size + 9 : size + 5;
    };
    total('Sub total', q.subTotal);
    if (Number(q.discountTotal)) total('Discount', `-${q.discountTotal}`);
    total('Taxable value', q.taxableTotal);
    if (on('taxBreakdown')) {
      if (Number(q.cgstTotal) || Number(q.sgstTotal)) { total('CGST', q.cgstTotal); total('SGST', q.sgstTotal); }
      if (Number(q.igstTotal)) total('IGST', q.igstTotal);
    } else {
      total('GST', String(Number(q.cgstTotal) + Number(q.sgstTotal) + Number(q.igstTotal)));
    }
    total('Total', q.grandTotal, true);
    const paragraph = (heading: string | null, txt: string) => {
      if (!txt) return;
      y += 8;
      if (y > bottom() - 30) { doc.addPage(); y = 40; }
      if (heading) { label(heading, left, y); y = doc.y + 2; }
      doc.font(regular).fontSize(cellSize).fillColor('#334155').text(txt, left, y, { width });
      y = doc.y + 2;
    };
    if (on('amountInWords')) paragraph(null, `Amount in words: ${amountInWords(q.grandTotal)}`);
    paragraph(null, fill(t.closingText, merge));
    if (on('terms')) paragraph('TERMS', q.terms ?? '');
    if (on('notes')) paragraph('NOTES', q.notes ?? '');
    if (on('signature')) {
      let sy = y + 24;
      if (sy > bottom() - 50) { doc.addPage(); sy = 60; }
      doc.font(regular).fontSize(size).fillColor('#0f172a').text(fill(t.signatureText, merge), left + width - 220, sy, { width: 220, align: 'right' })
        .text('Authorised signatory', left + width - 220, sy + 36, { width: 220, align: 'right' });
    }
    // The foot of every page, with page numbers once there is more than one.
    const footer = fill(t.footerText, merge);
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const page = range.count > 1 ? `Page ${i - range.start + 1} of ${range.count}` : '';
      const foot = [footer, page].filter(Boolean).join(' · ');
      if (foot) doc.font(regular).fontSize(7.5).fillColor('#94a3b8').text(foot, left, doc.page.height - 50, { width, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}
