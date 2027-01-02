import { describe, expect, it, vi } from 'vitest';
import type { Mail, Mailer } from '../auth/mailer.js';
import { createClock } from '../test/job-queue-contract.js';
import { createMemoryJobQueue } from '../test/memory-job-queue.js';
import {
  EMAIL_JOB,
  createEmailHandler,
  createJobHandlers,
  createQueuedMailer,
} from './email-job.js';
import { PermanentJobError } from './queue.js';
import { runNextJob } from './worker.js';

const mail: Mail = {
  to: 'ada@example.com',
  subject: 'Verify your email',
  text: 'Click http://localhost:5173/verify-email?token=abc',
};

function setup(transport: Mailer) {
  const clock = createClock();
  const queue = createMemoryJobQueue({ now: clock.now });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    clock,
    queue,
    mailer: createQueuedMailer(queue),
    run: () =>
      runNextJob({ queue, handlers: createJobHandlers(transport), logger, now: clock.now }),
  };
}

describe('the queued mailer', () => {
  it('only files the email as a job: nothing is sent while the request is running', async () => {
    const send = vi.fn(async () => undefined);
    const { mailer, queue } = setup({ send });

    await mailer.send(mail);

    expect(send).not.toHaveBeenCalled();
    expect(await queue.counts()).toEqual({ pending: 1, running: 0, dead: 0 });
    const job = await queue.claim(60_000);
    expect(job).toMatchObject({ type: EMAIL_JOB, payload: mail });
  });

  it('is delivered once the worker runs', async () => {
    const sent: Mail[] = [];
    const { mailer, run, queue } = setup({
      send: async (m) => {
        sent.push(m);
      },
    });

    await mailer.send(mail);
    expect(await run()).toBe('done');

    expect(sent).toEqual([mail]);
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 0 });
  });

  it('is delivered exactly once even after the provider failed twice', async () => {
    const sent: Mail[] = [];
    let calls = 0;
    const { mailer, run, clock } = setup({
      send: async (m) => {
        calls += 1;
        if (calls <= 2) throw new Error('provider timeout');
        sent.push(m);
      },
    });

    await mailer.send(mail);
    expect(await run()).toBe('retry');
    clock.advance(30_000);
    expect(await run()).toBe('retry');
    clock.advance(2 * 60_000);
    expect(await run()).toBe('done');
    expect(await run()).toBe('idle');

    expect(sent).toEqual([mail]);
  });

  it('gives up at once when the provider says the email can never be sent', async () => {
    const { mailer, run, queue } = setup({
      send: async () => {
        throw new PermanentJobError('rejected');
      },
    });

    await mailer.send(mail);
    expect(await run()).toBe('dead');
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 1 });
  });
});

describe('the email handler', () => {
  it('refuses a job that is not a proper email, for good', async () => {
    const handler = createEmailHandler({ send: vi.fn() });
    for (const payload of [null, {}, { to: 'a@example.com' }, 'text', { ...mail, subject: '' }]) {
      await expect(handler(payload, {} as never)).rejects.toBeInstanceOf(PermanentJobError);
    }
  });
});
