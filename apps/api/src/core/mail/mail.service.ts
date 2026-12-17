import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../../config';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Mail sent while NODE_ENV=test, for assertions. */
export const TEST_OUTBOX: Mail[] = [];

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A plain transactional email: heading, a few lines, one button. */
export function simpleMail(to: string, subject: string, heading: string, lines: string[], action?: { label: string; url: string }): Mail {
  const text = [heading, '', ...lines, ...(action ? ['', `${action.label}: ${action.url}`] : [])].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Segoe UI,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px">
<tr><td><h1 style="font-size:20px;margin:0 0 16px">${escape(heading)}</h1>
${lines.map((l) => `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">${escape(l)}</p>`).join('')}
${action ? `<p style="margin:24px 0"><a href="${escape(action.url)}" style="background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:14px;font-weight:600;display:inline-block">${escape(action.label)}</a></p>
<p style="font-size:12px;color:#6b7280;word-break:break-all">${escape(action.url)}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { to, subject, text, html };
}

/** SMTP when SMTP_HOST is set; otherwise the message is logged (development) or kept in TEST_OUTBOX (tests). */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private transport?: Transporter;

  async send(mail: Mail): Promise<void> {
    const c = config();
    if (c.NODE_ENV === 'test') {
      TEST_OUTBOX.push(mail);
      return;
    }
    if (!c.SMTP_HOST) {
      this.log.log(`(no SMTP_HOST) to ${mail.to}: ${mail.subject}\n${mail.text}`);
      return;
    }
    this.transport ??= nodemailer.createTransport({
      host: c.SMTP_HOST, port: c.SMTP_PORT, secure: c.SMTP_SECURE,
      ...(c.SMTP_USER ? { auth: { user: c.SMTP_USER, pass: c.SMTP_PASSWORD } } : {}),
    });
    try {
      await this.transport.sendMail({ from: c.MAIL_FROM, ...mail });
    } catch (e) {
      // Sign-up and password reset still succeed; the user can ask for the email again.
      this.log.error(`Could not send "${mail.subject}": ${(e as Error).message}`);
    }
  }
}
