import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../../config';

export interface Mail {
  /** One address, or several (documents sent to customers). */
  to: string | string[];
  cc?: string[];
  /** Replies go here: the salesperson who sent a quote, not the no-reply sender. */
  replyTo?: string;
  /** Display name in front of MAIL_FROM's address, e.g. "Asha Rao (Acme Pvt Ltd)". */
  fromName?: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** Mail sent while NODE_ENV=test, for assertions. */
export const TEST_OUTBOX: Mail[] = [];

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A plain transactional email: heading, a few lines, one button. */
export function simpleMail(to: string, subject: string, heading: string, lines: string[], action?: { label: string; url: string }): Mail {
  const text = [heading, '', ...lines, ...(action ? ['', `${action.label}: ${action.url}`] : [])].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Segoe UI,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px">
<tr><td><h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(heading)}</h1>
${lines.map((l) => `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">${escapeHtml(l)}</p>`).join('')}
${action ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:14px;font-weight:600;display:inline-block">${escapeHtml(action.label)}</a></p>
<p style="font-size:12px;color:#6b7280;word-break:break-all">${escapeHtml(action.url)}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { to, subject, text, html };
}

/** SMTP when SMTP_HOST is set; otherwise the message is logged (development) or kept in TEST_OUTBOX (tests). */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private transport?: Transporter;

  /** Account emails (sign-up, reset): a failure is logged, and the flow still succeeds; the user can ask again. */
  async send(mail: Mail): Promise<void> {
    try {
      await this.deliver(mail);
    } catch (e) {
      this.log.error(`Could not send "${mail.subject}": ${(e as Error).message}`);
    }
  }

  /**
   * Sends now and throws when the mail server refuses, for emails a person sends and must know about.
   * Answers whether it really left: without SMTP_HOST it is only logged (local development).
   */
  async deliver(mail: Mail): Promise<{ delivered: boolean }> {
    const c = config();
    if (c.NODE_ENV === 'test') {
      TEST_OUTBOX.push(mail);
      return { delivered: true };
    }
    if (c.BREVO_API_KEY) {
      await sendViaBrevo(c.BREVO_API_KEY, mail, c.MAIL_FROM);
      return { delivered: true };
    }
    if (!c.SMTP_HOST) {
      this.log.log(`(no SMTP_HOST) to ${[mail.to].flat().join(', ')}: ${mail.subject}\n${mail.text}`);
      return { delivered: false };
    }
    this.transport ??= nodemailer.createTransport({
      host: c.SMTP_HOST, port: c.SMTP_PORT, secure: c.SMTP_SECURE,
      // Fail in seconds, not nodemailer's two minutes, when the port is blocked or the server is silent.
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
      ...(c.SMTP_USER ? { auth: { user: c.SMTP_USER, pass: c.SMTP_PASSWORD } } : {}),
    });
    const { fromName, ...rest } = mail;
    await this.transport.sendMail({ ...rest, from: fromName ? withName(c.MAIL_FROM, fromName) : c.MAIL_FROM });
    return { delivered: true };
  }
}

/** "Asha <a@x.in>" or "a@x.in" as Brevo's { name, email }. */
function brevoParty(s: string): { name?: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s);
  return m ? { ...(m[1] ? { name: m[1] } : {}), email: m[2].trim() } : { email: s.trim() };
}

/** Brevo's transactional email API (https://api.brevo.com/v3/smtp/email); throws with Brevo's message when refused. */
export async function sendViaBrevo(apiKey: string, mail: Mail, mailFrom: string): Promise<void> {
  const from = brevoParty(mailFrom);
  const sender = mail.fromName ? { email: from.email, name: withName(mailFrom, mail.fromName).name } : from;
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      sender,
      to: [mail.to].flat().map((email) => ({ email })),
      ...(mail.cc?.length ? { cc: mail.cc.map((email) => ({ email })) } : {}),
      ...(mail.replyTo ? { replyTo: { email: mail.replyTo } } : {}),
      subject: mail.subject,
      htmlContent: mail.html,
      textContent: mail.text,
      ...(mail.attachments?.length ? { attachment: mail.attachments.map((a) => ({ name: a.filename, content: a.content.toString('base64') })) } : {}),
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(`Brevo answered ${res.status}: ${body.message ?? res.statusText}`);
  }
}

/** MAIL_FROM's address with another display name: "Asha (Acme)" <no-reply@acme.in>. */
export function withName(from: string, name: string): { name: string; address: string } {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  return { name: name.replace(/["<>\r\n]/g, '').slice(0, 100), address };
}
