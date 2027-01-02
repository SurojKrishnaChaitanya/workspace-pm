import { z } from 'zod';
import type { Mail, Mailer } from '../auth/mailer.js';
import { PermanentJobError } from './queue.js';
import type { JobQueue } from './queue.js';
import type { JobHandler } from './worker.js';

export const EMAIL_JOB = 'email.send';

const mailSchema = z.object({
  to: z.string().min(3).max(254),
  subject: z.string().min(1).max(998),
  text: z.string().min(1),
});

/**
 * The mailer the services use. It does not send anything: it files the email as a job and
 * returns at once. So a slow or broken email provider can never slow down or break a signup.
 */
export function createQueuedMailer(queue: JobQueue): Mailer {
  return {
    async send(mail: Mail) {
      await queue.enqueue(EMAIL_JOB, mail);
    },
  };
}

/** What the worker does with an email job: hand it to the real mailer. */
export function createEmailHandler(transport: Mailer): JobHandler {
  return async (payload) => {
    const parsed = mailSchema.safeParse(payload);
    // A job that is not a proper email will never become one
    if (!parsed.success) throw new PermanentJobError('Email job has an invalid payload');
    await transport.send(parsed.data);
  };
}

/** Every job type the worker knows. */
export function createJobHandlers(transport: Mailer): Record<string, JobHandler> {
  return { [EMAIL_JOB]: createEmailHandler(transport) };
}
