import { describe, expect, it, vi } from 'vitest';
import { PermanentJobError } from '../jobs/queue.js';
import { createBrevoMailer } from './brevo-mailer.js';

const mail = { to: 'ada@example.com', subject: 'Hello', text: 'Click http://x/?token=SECRET' };
const KEY = 'xkeysib-very-secret-key';

function mailerWith(respond: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) => respond());
  const mailer = createBrevoMailer({
    apiKey: KEY,
    fromEmail: 'noreply@example.com',
    fromName: 'TaskHive',
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { mailer, fetchMock };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the Brevo mailer', () => {
  it('posts the email to Brevo with the key in a header, not in the body', async () => {
    const { mailer, fetchMock } = mailerWith(() => json(201, { messageId: 'x' }));

    await mailer.send(mail);

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['api-key']).toBe(KEY);
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { name: 'TaskHive', email: 'noreply@example.com' },
      to: [{ email: 'ada@example.com' }],
      subject: 'Hello',
      textContent: mail.text,
    });
    expect(init.body as string).not.toContain(KEY);
  });

  it.each([400, 401, 403, 404])('treats %i as a permanent failure', async (status) => {
    const { mailer } = mailerWith(() => json(status, { code: 'unauthorized', message: 'nope' }));
    await expect(mailer.send(mail)).rejects.toBeInstanceOf(PermanentJobError);
  });

  it.each([408, 429, 500, 502, 503])('treats %i as worth trying again', async (status) => {
    const { mailer } = mailerWith(() => json(status, { code: 'busy' }));
    const error = await mailer.send(mail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentJobError);
  });

  it('treats a network failure as worth trying again', async () => {
    const { mailer } = mailerWith(() => {
      throw new TypeError('fetch failed');
    });
    const error = await mailer.send(mail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentJobError);
  });

  it('survives an unreadable error body', async () => {
    const { mailer } = mailerWith(() => new Response('<html>oops</html>', { status: 502 }));
    await expect(mailer.send(mail)).rejects.toThrow('Brevo responded 502');
  });

  it('never puts the key, the address or the email text into an error', async () => {
    for (const status of [401, 429, 500]) {
      const { mailer } = mailerWith(() => json(status, { code: 'x', message: `bad ${KEY}` }));
      const error = (await mailer.send(mail).catch((e: unknown) => e)) as Error;
      expect(error.message).not.toContain(KEY);
      expect(error.message).not.toContain('SECRET');
      expect(error.message).not.toContain('ada@example.com');
    }
  });
});
