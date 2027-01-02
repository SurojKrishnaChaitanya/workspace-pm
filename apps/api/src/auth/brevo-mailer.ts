import { PermanentJobError } from '../jobs/queue.js';
import type { Mailer } from './mailer.js';

export interface BrevoOptions {
  apiKey: string;
  fromEmail: string;
  fromName: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

/**
 * Sends email through Brevo's HTTP API. Errors are sorted for the job worker:
 *  - "try again later" (network trouble, 429, 5xx, timeouts): plain Error, the job is retried
 *  - "this will never work" (bad key, unverified sender, invalid address): PermanentJobError
 * The API key and the email text never appear in an error message.
 */
export function createBrevoMailer(options: BrevoOptions): Mailer {
  const doFetch = options.fetch ?? fetch;

  return {
    async send(mail) {
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: 'POST',
          headers: {
            'api-key': options.apiKey,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            sender: { name: options.fromName, email: options.fromEmail },
            to: [{ email: mail.to }],
            subject: mail.subject,
            textContent: mail.text,
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
        });
      } catch {
        throw new Error('Could not reach Brevo (network error or timeout)');
      }

      if (response.ok) return;

      // Brevo explains refusals as { code, message }
      let reason = '';
      try {
        const body = (await response.json()) as { code?: unknown };
        if (typeof body.code === 'string') reason = `: ${body.code}`;
      } catch {
        // no readable body; the status is enough
      }

      const retryable =
        response.status === 408 || response.status === 429 || response.status >= 500;
      if (retryable) throw new Error(`Brevo responded ${response.status}${reason}`);
      throw new PermanentJobError(`Brevo rejected the email (${response.status}${reason})`);
    },
  };
}
