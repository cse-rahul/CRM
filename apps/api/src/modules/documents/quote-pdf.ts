import { amountInWords } from '@crm/money';
import PDFDocument from 'pdfkit';
import { periodWord } from '../licences/schedule';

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
}
interface Address { line1?: string; line2?: string; city?: string; stateCode?: string; pincode?: string }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d: string | null) => (d ? `${d.slice(8, 10)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}` : '');
/** Indian digit grouping without relying on the runtime's locale data: 1,70,95,890.00 */
export function rupees(v: string | number): string {
  const [int, dec = '00'] = Number(v).toFixed(2).split('.');
  const neg = int!.startsWith('-');
  const digits = neg ? int!.slice(1) : int!;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rs. ${rest ? `${rest},${last3}` : last3}.${dec}`;
}
const addressText = (a: Address | null) => (a ? [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '');

/** How one kind of document prints: its title, the lines under the number, and what the foot says. */
export interface PdfOptions {
  title: string;
  /** Under the title, right-aligned: number, dates, subscription. */
  headerLines: string[];
  footer: string;
  /** Tax invoices: the total in words, place of supply and a signature block. */
  taxInvoice?: boolean;
}

/** Render a quote version as an A4 PDF (pure JavaScript, built-in Helvetica). */
export function renderQuotePdf(s: QuoteSnapshot): Promise<Buffer> {
  const q = s.quote;
  return renderDocumentPdf(s, {
    title: 'QUOTATION',
    headerLines: [
      `${q.number ?? 'Draft'} · version ${s.revision}`,
      `Date ${day(q.quoteDate)}${q.validUntil ? ` · valid until ${day(q.validUntil)}` : ''}`,
      ...(q.subscriptionStart && q.subscriptionEnd ? [`Subscription ${day(q.subscriptionStart)} to ${day(q.subscriptionEnd)}`] : []),
    ],
    footer: `Version ${s.revision} saved ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC · Nimit360`,
  });
}

/**
 * An issued invoice as a GST tax invoice. The snapshot uses the quote's shape: quoteDate holds the invoice date and
 * validUntil the due date.
 */
/** Every invoice prints as a PROFORMA INVOICE, marked as not a tax invoice (tax invoices come from the accounts software). */
export function renderInvoicePdf(s: QuoteSnapshot, _o: { proforma?: boolean } = {}): Promise<Buffer> {
  const q = s.quote;
  return renderDocumentPdf(s, {
    title: 'PROFORMA INVOICE',
    headerLines: [
      `Proforma invoice ${q.number ?? 'Draft'}`,
      'Not a tax invoice',
      `Date ${day(q.quoteDate)}${q.validUntil ? ` · due ${day(q.validUntil)}` : ''}`,
      ...(q.subscriptionStart && q.subscriptionEnd ? [`Subscription ${day(q.subscriptionStart)} to ${day(q.subscriptionEnd)}`] : []),
    ],
    footer: `Printed ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC · This is a computer-generated invoice · Nimit360`,
    taxInvoice: true,
  });
}

function renderDocumentPdf(s: QuoteSnapshot, o: PdfOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${o.title} ${s.quote.number ?? ''}`.trim(), Producer: 'Nimit360' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const width = doc.page.width - 80;
    const q = s.quote;

    // Header: who quotes, and the quote itself.
    doc.font('Helvetica-Bold').fontSize(16).text(s.entity?.legalName ?? o.title, left, 40, { width: width * 0.6 });
    doc.font('Helvetica').fontSize(9).fillColor('#475569');
    if (s.entity) doc.text(`GSTIN ${s.entity.gstin}`).text(s.entity.address, { width: width * 0.6 });
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(14).text(o.title, left + width * 0.6, 40, { width: width * 0.4, align: 'right' });
    doc.font('Helvetica').fontSize(9);
    for (const line of o.headerLines) doc.text(line, { width: width * 0.4, align: 'right' });

    // Customer.
    let y = Math.max(doc.y, 110) + 14;
    doc.moveTo(left, y).lineTo(left + width, y).strokeColor('#e2e8f0').stroke();
    y += 10;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('BILL TO', left, y);
    const partyName = (who: string | null | undefined) => (who === 'End customer' && s.endCustomer ? s.endCustomer.name : s.account?.name ?? '');
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(partyName(q.billTo), left, y + 12);
    doc.font('Helvetica').fontSize(9).fillColor('#334155');
    if (q.customerGstin) doc.text(`GSTIN ${q.customerGstin}`);
    if (q.billingAddress) doc.text(addressText(q.billingAddress), { width: width * 0.6 });
    if (o.taxInvoice && q.placeOfSupply) doc.text(`Place of supply: ${q.placeOfSupply}`);
    if (s.endCustomer && q.billTo !== 'End customer') doc.text(`End customer: ${s.endCustomer.name}`, { width: width * 0.6 });
    // Ship to, when it is another party or another address than the bill-to.
    const shipName = partyName(q.shipTo);
    const sameAddress = JSON.stringify(q.shippingAddress ?? null) === JSON.stringify(q.billingAddress ?? null);
    if (q.shippingAddress && (shipName !== partyName(q.billTo) || !sameAddress)) {
      doc.moveDown(0.5).font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('SHIP TO', { width: width * 0.6 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text(shipName, { width: width * 0.6 });
      doc.font('Helvetica').fontSize(9).fillColor('#334155').text(addressText(q.shippingAddress), { width: width * 0.6 });
    }
    if (s.cloudTenant) doc.text(`Microsoft tenant: ${s.cloudTenant.primaryDomain}${s.cloudTenant.directoryId ? ` (${s.cloudTenant.directoryId})` : ''}`, { width: width * 0.6 });
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('SUBJECT', left + width * 0.62, y);
    doc.font('Helvetica').fontSize(10).fillColor('#0f172a').text(q.subject, left + width * 0.62, y + 12, { width: width * 0.38 });

    // Lines.
    y = Math.max(doc.y, y + 50) + 16;
    const cols = [
      { key: '#', w: 22, align: 'left' as const }, { key: 'Description', w: width - 22 - 52 - 40 - 70 - 36 - 70, align: 'left' as const },
      { key: 'HSN/SAC', w: 52, align: 'left' as const }, { key: 'Qty', w: 40, align: 'right' as const }, { key: 'Rate', w: 70, align: 'right' as const },
      { key: 'GST %', w: 36, align: 'right' as const }, { key: 'Taxable', w: 70, align: 'right' as const },
    ];
    const row = (cells: string[], bold = false, shade = false) => {
      const heights = cells.map((c, i) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).heightOfString(c, { width: cols[i]!.w - 6 }));
      const h = Math.max(...heights) + 8;
      if (y + h > doc.page.height - 120) { doc.addPage(); y = 40; }
      if (shade) doc.rect(left, y, width, h).fill('#f1f5f9');
      let x = left;
      cells.forEach((c, i) => {
        doc.fillColor('#0f172a').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).text(c, x + 3, y + 4, { width: cols[i]!.w - 6, align: cols[i]!.align });
        x += cols[i]!.w;
      });
      y += h;
      doc.moveTo(left, y).lineTo(left + width, y).strokeColor('#e2e8f0').stroke();
    };
    row(cols.map((c) => c.key), true, true);
    s.lines.forEach((l, i) => {
      const sn = l.snapshot as { listPrice?: string; remainingDays?: number; cycleDays?: number } | null;
      const detail = sn?.remainingDays && sn.cycleDays
        ? `\nList ${rupees(sn.listPrice ?? l.unitPrice)} per user per ${periodWord(l.billingTerm)} × ${sn.remainingDays}/${sn.cycleDays} days`
        : l.billingTerm && l.serviceStart ? `\n${l.billingTerm}, ${day(l.serviceStart)}${l.termEnd ? ` to ${day(l.termEnd)}` : ''}` : '';
      const disc = Number(l.discountPercent) ? `\nDiscount ${Number(l.discountPercent)}%` : '';
      // Hardware warranty, AMC or support cover (a licence's term already shows above).
      const cover = l.coverageType && l.coverageType !== 'Subscription' && (l.coverageStart || l.coverageEnd)
        ? `\n${l.coverageType}: ${l.coverageStart ? day(l.coverageStart) : 'from delivery'}${l.coverageEnd ? ` to ${day(l.coverageEnd)}` : ''}` : '';
      row([String(i + 1), `${l.description}${detail}${cover}${disc}`, l.hsnSac ?? '', String(Number(l.quantity)), rupees(l.unitPrice).replace('Rs. ', ''), String(Number(l.taxRate)), rupees(l.taxable).replace('Rs. ', '')]);
    });

    // Totals.
    y += 10;
    const total = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9).fillColor('#0f172a')
        .text(label, left + width - 260, y, { width: 150, align: 'right' }).text(rupees(value), left + width - 105, y, { width: 105, align: 'right' });
      y += bold ? 18 : 14;
    };
    total('Sub total', q.subTotal);
    if (Number(q.discountTotal)) total('Discount', `-${q.discountTotal}`);
    total('Taxable value', q.taxableTotal);
    if (Number(q.cgstTotal) || Number(q.sgstTotal)) { total('CGST', q.cgstTotal); total('SGST', q.sgstTotal); }
    if (Number(q.igstTotal)) total('IGST', q.igstTotal);
    total('Total', q.grandTotal, true);
    if (o.taxInvoice) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#334155').text(`Amount in words: ${amountInWords(q.grandTotal)}`, left, y, { width });
      y = doc.y + 4;
    }

    if (q.terms || q.notes) {
      y += 10;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('TERMS', left, y);
      doc.font('Helvetica').fontSize(8.5).fillColor('#334155').text([q.terms, q.notes].filter(Boolean).join('\n\n'), left, y + 12, { width });
    }
    if (o.taxInvoice && s.entity) {
      const sy = Math.max(doc.y + 24, y + 24);
      if (sy > doc.page.height - 110) doc.addPage();
      const top = sy > doc.page.height - 110 ? 60 : sy;
      doc.font('Helvetica').fontSize(9).fillColor('#0f172a').text(`For ${s.entity.legalName}`, left + width - 220, top, { width: 220, align: 'right' })
        .text('Authorised signatory', left + width - 220, top + 36, { width: 220, align: 'right' });
    }
    doc.font('Helvetica').fontSize(7.5).fillColor('#94a3b8').text(o.footer, left, doc.page.height - 50, { width, align: 'center' });
    doc.end();
  });
}
