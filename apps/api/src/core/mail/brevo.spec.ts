import { sendViaBrevo } from './mail.service';

describe('sendViaBrevo', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('posts sender, recipients, reply-to and the PDF as base64', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{"messageId":"m1"}', { status: 201 });
    }) as unknown as typeof fetch;

    await sendViaBrevo('key-1', {
      to: ['a@x.in', 'b@x.in'], cc: ['c@x.in'], replyTo: 'rep@acme.in', fromName: 'Asha (Acme)',
      subject: 'Quote Q-1', text: 'hi', html: '<p>hi</p>',
      attachments: [{ filename: 'Q-1.pdf', content: Buffer.from('PDF'), contentType: 'application/pdf' }],
    }, 'Nimit360 <no-reply@acme.in>');

    expect(calls[0].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((calls[0].init.headers as Record<string, string>)['api-key']).toBe('key-1');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      sender: { email: 'no-reply@acme.in', name: 'Asha (Acme)' },
      to: [{ email: 'a@x.in' }, { email: 'b@x.in' }],
      cc: [{ email: 'c@x.in' }],
      replyTo: { email: 'rep@acme.in' },
      subject: 'Quote Q-1', htmlContent: '<p>hi</p>', textContent: 'hi',
      attachment: [{ name: 'Q-1.pdf', content: Buffer.from('PDF').toString('base64') }],
    });
  });

  it('uses MAIL_FROM as is without a display name, and throws Brevo\'s message when refused', async () => {
    let body: { sender: unknown } = { sender: null };
    global.fetch = jest.fn(async (_u: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response('{"message":"Sender not valid"}', { status: 400 });
    }) as unknown as typeof fetch;
    await expect(sendViaBrevo('k', { to: 'a@x.in', subject: 's', text: 't', html: 'h' }, 'Nimit360 <no-reply@acme.in>'))
      .rejects.toThrow('Brevo answered 400: Sender not valid');
    expect(body.sender).toEqual({ name: 'Nimit360', email: 'no-reply@acme.in' });
  });
});
