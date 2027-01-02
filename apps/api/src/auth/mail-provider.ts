import type { Env } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { createBrevoMailer } from './brevo-mailer.js';
import { createConsoleMailer } from './mailer.js';
import type { Mailer } from './mailer.js';

/**
 * The mailer that really delivers: Brevo when BREVO_API_KEY is set, otherwise the terminal
 * (development, or production before email is configured: links are then NOT logged).
 */
export function createMailTransport(env: Env, logger: Logger): Mailer {
  if (env.BREVO_API_KEY && env.MAIL_FROM_EMAIL) {
    logger.info({ from: env.MAIL_FROM_EMAIL }, 'Email goes out through Brevo');
    return createBrevoMailer({
      apiKey: env.BREVO_API_KEY,
      fromEmail: env.MAIL_FROM_EMAIL,
      fromName: env.MAIL_FROM_NAME,
    });
  }
  return createConsoleMailer(logger, { includeBody: env.NODE_ENV !== 'production' });
}
