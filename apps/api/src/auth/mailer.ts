import type { Logger } from '../lib/logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/**
 * Stand-in for real email, until Phase 3 adds a provider and a background queue.
 * In development it prints the whole email (including the link) to the terminal,
 * so you can click verification and reset links without any email setup.
 */
export function createConsoleMailer(logger: Logger, options: { includeBody: boolean }): Mailer {
  return {
    send(mail) {
      if (options.includeBody) {
        logger.info({ to: mail.to, subject: mail.subject }, `EMAIL\n${mail.text}`);
      } else {
        // Links are credentials: never write them to production logs
        logger.warn(
          { to: mail.to, subject: mail.subject },
          'Email not sent: no email provider is configured yet',
        );
      }
      return Promise.resolve();
    },
  };
}
