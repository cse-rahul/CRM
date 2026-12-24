import { Body, Controller, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { RequirePermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { escapeHtml, MailService } from '../../core/mail/mail.service';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';
import { recordEvent } from '../subscriptions/events';
import { PrintTemplatesService } from './print-templates';
import { rupees } from './quote-pdf';
import { QuoteVersionsService } from './quote-versions';

type Row = Record<string, unknown>;
const zTemplateId = z.string().uuid('Unknown template').optional();
type DocModule = 'QUOTE' | 'INVOICE';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (v: unknown) => { const d = v ? String(v).slice(0, 10) : ''; return d ? `${d.slice(8, 10)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}` : ''; };
const NOUN: Record<DocModule, string> = { QUOTE: 'quotation', INVOICE: 'invoice' };

const address = z.string().trim().toLowerCase().email('Enter valid email addresses').max(254);
export const SendBody = z.object({
  to: z.array(address).min(1, 'Add at least one recipient').max(10, 'At most 10 recipients'),
  cc: z.array(address).max(10, 'At most 10 in Cc').default([]),
  subject: z.string().trim().min(1, 'Enter a subject').max(200),
  message: z.string().trim().min(1, 'Write a message').max(10_000),
  /** The print template for the PDF; none: the module's default. */
  templateId: z.string().uuid().nullable().optional(),
}).strict();
export type SendBody = z.infer<typeof SendBody>;

/**
 * Send a quote or an invoice to the customer by email, with its PDF. The salesperson's address is the reply-to, so
 * answers reach them. Each email is kept on the record (Emails tab) and on its timeline. A quote goes out as a saved
 * version (a new one when it changed since the last), and a draft quote becomes Sent. Invoices go out once issued.
 */
@Injectable()
export class DocumentEmailService {
  constructor(
    private readonly db: DatabaseService,
    private readonly records: RecordsService,
    private readonly versions: QuoteVersionsService,
    private readonly mail: MailService,
    private readonly templates: PrintTemplatesService,
  ) {}

  /** What the compose window starts with: the contact (or account) email, a subject and a message to edit. */
  async draft(module: DocModule, id: string) {
    const row = await this.records.get(module, id);
    this.assertSendable(module, row);
    const ctx = await this.context(row);
    const noun = NOUN[module];
    const number = row.number ? String(row.number) : 'draft';
    const total = rupees(String(row.grandTotal ?? '0'));
    const greeting = ctx.contact?.firstName ? `Dear ${ctx.contact.firstName},` : 'Dear Sir/Madam,';
    const body = module === 'QUOTE'
      ? `Please find attached our quotation ${number} for ${String(row.subject)}, for a total of ${total}${row.validUntil ? `, valid until ${day(row.validUntil)}` : ''}.`
      : `Please find attached invoice ${number} dated ${day(row.invoiceDate)} for ${total}${row.dueDate ? `, due on ${day(row.dueDate)}` : ''}.`;
    return {
      to: [ctx.contact?.email ?? ctx.account?.email].filter((e): e is string => !!e),
      cc: [],
      subject: `${module === 'QUOTE' ? 'Quotation' : 'Invoice'} ${number} from ${ctx.from}`,
      message: `${greeting}\n\n${body}\n\nPlease let me know if you have any questions.\n\nRegards,\n${ctx.user.name}\n${ctx.from}`,
      replyTo: ctx.user.email,
      attachment: { filename: `${(row.number ? String(row.number) : noun).replace(/[^\w.-]+/g, '-')}.pdf` },
      missingEmail: !ctx.contact?.email && !ctx.account?.email,
    };
  }

  async send(module: DocModule, id: string, body: SendBody) {
    const row = await this.records.get(module, id);
    this.assertSendable(module, row);
    const ctx = await this.context(row);
    const attachment = module === 'QUOTE' ? await this.versions.current(id, body.templateId) : await this.templates.pdf('INVOICE', row, body.templateId);
    const html = emailHtml(body.message, {
      title: `${module === 'QUOTE' ? 'Quotation' : 'Invoice'} ${row.number ? String(row.number) : ''}`.trim(),
      rows: [
        ['Amount', rupees(String(row.grandTotal ?? '0'))],
        ...(module === 'QUOTE' && row.validUntil ? [['Valid until', day(row.validUntil)] as [string, string]] : []),
        ...(module === 'INVOICE' && row.dueDate ? [['Due date', day(row.dueDate)] as [string, string]] : []),
      ],
      from: ctx.from,
    });
    const { delivered } = await this.mail.deliver({
      to: body.to, cc: body.cc.length ? body.cc : undefined, replyTo: ctx.user.email, fromName: `${ctx.user.name} (${ctx.from})`,
      subject: body.subject, text: body.message, html,
      attachments: [{ filename: attachment.filename, content: attachment.pdf, contentType: 'application/pdf' }],
    }).catch((e: Error) => { throw AppError.unprocessable('MAIL_FAILED', `The mail server did not accept the email: ${e.message}`); });

    const p = RequestContext.principal();
    const revision = 'revision' in attachment ? (attachment.revision as number) : null;
    return this.db.tx(async (tx) => {
      const msg = await tx.emailMessage.create({
        data: {
          tenantId: p.tenantId, module, recordId: id, toAddresses: body.to, ccAddresses: body.cc, replyTo: ctx.user.email,
          subject: body.subject, body: body.message, quoteRevision: revision, status: delivered ? 'SENT' : 'LOGGED', sentBy: p.userId,
          attachments: [{ filename: attachment.filename, size: attachment.pdf.length }] as Prisma.InputJsonValue,
        },
        select: { id: true, sentAt: true, status: true },
      });
      let markedSent = false;
      if (module === 'QUOTE' && row.status === 'Draft') {
        markedSent = (await tx.quote.updateMany({ where: { id, status: 'Draft' }, data: { status: 'Sent', version: { increment: 1 } } })).count > 0;
      }
      await recordEvent(tx, module, id, 'EMAIL_SENT', { emailId: msg.id, to: body.to, subject: body.subject, revision, delivered });
      return { ...msg, revision, markedSent };
    });
  }

  async list(module: DocModule, id: string) {
    await this.records.get(module, id);
    const rows = await this.db.tx(async (tx) => {
      const msgs = await tx.emailMessage.findMany({ where: { module, recordId: id }, orderBy: { sentAt: 'desc' }, take: 100 });
      const users = await tx.user.findMany({ where: { id: { in: [...new Set(msgs.map((m) => m.sentBy).filter((u): u is string => !!u))] } }, select: { id: true, name: true } });
      const name = new Map(users.map((u) => [u.id, u.name]));
      return msgs.map(({ tenantId: _t, sentBy, ...m }) => ({ ...m, sentBy: sentBy ? { id: sentBy, name: name.get(sentBy) ?? null } : null }));
    });
    return { items: rows };
  }

  private assertSendable(module: DocModule, row: Row): void {
    if (module === 'INVOICE' && row.status === 'Draft') {
      throw row.invoiceType === 'Proforma'
        ? AppError.conflict('PROFORMA_NOT_SENT', 'Finalise the proforma before sending it: a draft has no proforma number yet')
        : AppError.conflict('INVOICE_NOT_ISSUED', 'Issue the invoice before sending it: a draft has no invoice number yet');
    }
    if (module === 'INVOICE' && row.status === 'Cancelled') throw AppError.conflict('INVOICE_CANCELLED', 'This invoice is cancelled');
  }

  /** The issued invoice's PDF, with the template picked (else the default one). */
  async invoicePdfFile(id: string, templateId?: string | null) {
    const row = await this.records.get('INVOICE', id);
    if (row.status === 'Draft') {
      throw row.invoiceType === 'Proforma'
        ? AppError.conflict('PROFORMA_NOT_SENT', 'Finalise the proforma first: a draft has no proforma number yet')
        : AppError.conflict('INVOICE_NOT_ISSUED', 'Issue the invoice first: a draft has no invoice number yet');
    }
    return this.templates.pdf('INVOICE', row, templateId);
  }

  private async context(row: Row) {
    const p = RequestContext.principal();
    return this.db.tx(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId }, select: { name: true, email: true } });
      const contact = row.contactId ? await tx.contact.findUnique({ where: { id: String(row.contactId) }, select: { firstName: true, email: true } }) : null;
      const account = row.accountId ? await tx.account.findUnique({ where: { id: String(row.accountId) }, select: { email: true } }) : null;
      const entity = row.entityId ? await tx.issuingEntity.findUnique({ where: { id: String(row.entityId) }, select: { legalName: true } }) : null;
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { name: true } });
      return { user, contact, account, from: entity?.legalName ?? tenant.name };
    });
  }
}

/** The message as written (escaped, paragraphs kept), a small summary of the document, and who it is from. */
function emailHtml(message: string, o: { title: string; rows: [string, string][]; from: string }): string {
  const paras = message.split(/\n{2,}/).map((p) => `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const rows = o.rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#6b7280;font-size:13px">${escapeHtml(k)}</td><td style="padding:4px 0;font-size:13px;font-weight:600">${escapeHtml(v)}</td></tr>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Segoe UI,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px"><tr><td>
${paras}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0 4px;border:1px solid #e5e7eb;border-radius:8px;padding:12px 16px;width:100%">
<tr><td colspan="2" style="font-size:14px;font-weight:600;padding-bottom:6px">${escapeHtml(o.title)} <span style="font-weight:400;color:#6b7280">(PDF attached)</span></td></tr>${rows}</table>
</td></tr></table>
<p style="font-size:12px;color:#9ca3af;margin:16px 0 0">Sent by ${escapeHtml(o.from)} with Nimit360</p>
</td></tr></table></body></html>`;
}

@Controller('quotes/:id')
export class QuoteEmailController {
  constructor(private readonly email: DocumentEmailService, private readonly versions: QuoteVersionsService) {}

  @Get('email-draft')
  @RequirePermission('QUOTE', 'view')
  draft(@Param('id', ParseUUIDPipe) id: string) { return this.email.draft('QUOTE', id); }

  @Post('email')
  @HttpCode(201)
  @RequirePermission('QUOTE', 'edit')
  send(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SendBody)) body: SendBody) { return this.email.send('QUOTE', id, body); }

  @Get('emails')
  @RequirePermission('QUOTE', 'view')
  list(@Param('id', ParseUUIDPipe) id: string) { return this.email.list('QUOTE', id); }

  /** The quote's PDF with a template: the latest version when nothing changed, else a new version saved now. */
  @Get('pdf')
  @RequirePermission('QUOTE', 'view')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query('templateId', new ZodPipe(zTemplateId)) templateId?: string) {
    const { pdf, filename } = await this.versions.current(id, templateId);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${filename}"` });
  }
}

@Controller('sales-orders/:id')
export class SalesOrderPdfController {
  constructor(private readonly records: RecordsService, private readonly templates: PrintTemplatesService) {}

  @Get('pdf')
  @RequirePermission('SALES_ORDER', 'view')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query('templateId', new ZodPipe(zTemplateId)) templateId?: string) {
    const { pdf, filename } = await this.templates.pdf('SALES_ORDER', await this.records.get('SALES_ORDER', id), templateId);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${filename}"` });
  }
}

@Controller('invoices/:id')
export class InvoiceEmailController {
  constructor(private readonly email: DocumentEmailService) {}

  @Get('email-draft')
  @RequirePermission('INVOICE', 'view')
  draft(@Param('id', ParseUUIDPipe) id: string) { return this.email.draft('INVOICE', id); }

  @Post('email')
  @HttpCode(201)
  @RequirePermission('INVOICE', 'edit')
  send(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SendBody)) body: SendBody) { return this.email.send('INVOICE', id, body); }

  @Get('emails')
  @RequirePermission('INVOICE', 'view')
  list(@Param('id', ParseUUIDPipe) id: string) { return this.email.list('INVOICE', id); }

  /** The tax invoice PDF of an issued invoice. */
  @Get('pdf')
  @RequirePermission('INVOICE', 'view')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query('templateId', new ZodPipe(zTemplateId)) templateId?: string) {
    const { pdf, filename } = await this.email.invoicePdfFile(id, templateId);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${filename}"` });
  }
}
