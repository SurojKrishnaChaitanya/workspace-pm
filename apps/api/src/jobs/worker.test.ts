import { describe, expect, it, vi } from 'vitest';
import { createClock } from '../test/job-queue-contract.js';
import { createMemoryJobQueue } from '../test/memory-job-queue.js';
import { PermanentJobError } from './queue.js';
import { retryDelayMs, runNextJob, startWorker } from './worker.js';
import type { JobHandler } from './worker.js';

const MINUTE = 60_000;

function setup(handlers: Record<string, JobHandler>) {
  const clock = createClock();
  const queue = createMemoryJobQueue({ now: clock.now });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const run = (extra: { handlerTimeoutMs?: number } = {}) =>
    runNextJob({ queue, handlers, logger, now: clock.now, ...extra });
  return { clock, queue, logger, run };
}

describe('retry timing', () => {
  it('waits longer after each failure, up to an hour', () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMs)).toEqual([
      30_000,
      2 * MINUTE,
      8 * MINUTE,
      32 * MINUTE,
      60 * MINUTE,
      60 * MINUTE,
    ]);
  });
});

describe('running one job', () => {
  it('does nothing when the queue is empty', async () => {
    const { run } = setup({});
    expect(await run()).toBe('idle');
  });

  it('runs the handler with the payload and removes the job', async () => {
    const seen: unknown[] = [];
    const { queue, run } = setup({
      thing: async (payload) => {
        seen.push(payload);
      },
    });
    await queue.enqueue('thing', { n: 1 });

    expect(await run()).toBe('done');
    expect(seen).toEqual([{ n: 1 }]);
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 0 });
  });

  it('retries a failure later, with growing waits, and finally buries the job', async () => {
    let calls = 0;
    const { queue, clock, run } = setup({
      flaky: async () => {
        calls += 1;
        throw new Error('provider is down');
      },
    });
    await queue.enqueue('flaky', {}, { maxAttempts: 3 });

    expect(await run()).toBe('retry');
    expect(await run()).toBe('idle'); // not due yet

    clock.advance(30_000);
    expect(await run()).toBe('retry');
    clock.advance(30_000);
    expect(await run()).toBe('idle'); // second wait is 2 minutes

    clock.advance(90_000);
    expect(await run()).toBe('dead'); // third and last attempt
    expect(calls).toBe(3);
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 1 });
  });

  it('succeeds on a later attempt and then leaves nothing behind', async () => {
    let calls = 0;
    const { queue, clock, run } = setup({
      eventually: async () => {
        calls += 1;
        if (calls < 3) throw new Error('not yet');
      },
    });
    await queue.enqueue('eventually', {});

    expect(await run()).toBe('retry');
    clock.advance(30_000);
    expect(await run()).toBe('retry');
    clock.advance(2 * MINUTE);
    expect(await run()).toBe('done');
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 0 });
  });

  it('does not retry a permanent failure', async () => {
    let calls = 0;
    const { queue, run } = setup({
      hopeless: async () => {
        calls += 1;
        throw new PermanentJobError('the address does not exist');
      },
    });
    await queue.enqueue('hopeless', {});

    expect(await run()).toBe('dead');
    expect(calls).toBe(1);
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 1 });
  });

  it('buries a job nobody knows how to do', async () => {
    const { queue, run } = setup({});
    await queue.enqueue('mystery', {});
    expect(await run()).toBe('dead');
    expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 1 });
  });

  it('treats a handler that hangs as a failure to retry', async () => {
    const { queue, run } = setup({ slow: () => new Promise<void>(() => undefined) });
    await queue.enqueue('slow', {});

    expect(await run({ handlerTimeoutMs: 20 })).toBe('retry');
    expect(await queue.counts()).toEqual({ pending: 1, running: 0, dead: 0 });
  });

  it('gives up on a job whose workers keep stopping before they finish it', async () => {
    const handler = vi.fn(async () => undefined);
    const { queue, clock, run } = setup({ crashy: handler });
    await queue.enqueue('crashy', {}, { maxAttempts: 2 });

    // Two workers claim it and "crash" (never report back); the lock runs out each time
    await queue.claim(60_000);
    clock.advance(61_000);
    await queue.claim(60_000);
    clock.advance(61_000);

    expect(await run()).toBe('dead');
    expect(handler).not.toHaveBeenCalled();
  });

  it('never writes the job payload to the log, because emails carry sign-in links', async () => {
    const secret = 'token=SUPER-SECRET-LINK-TOKEN';
    const { queue, clock, logger, run } = setup({
      email: async () => {
        throw new Error('provider is down');
      },
    });
    await queue.enqueue('email', { to: 'a@example.com', text: secret }, { maxAttempts: 2 });

    await run();
    clock.advance(MINUTE);
    await run();

    const everything = JSON.stringify([
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(everything).not.toContain('SUPER-SECRET');
    expect(everything).not.toContain('a@example.com');
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('the worker loop', () => {
  it('picks up jobs as they arrive and stops cleanly', async () => {
    const done: number[] = [];
    const queue = createMemoryJobQueue();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const worker = startWorker({
      queue,
      logger,
      pollMs: 5,
      handlers: {
        count: async (payload) => {
          done.push((payload as { n: number }).n);
        },
      },
    });

    for (let n = 1; n <= 3; n++) await queue.enqueue('count', { n });
    await vi.waitFor(() => expect(done).toEqual([1, 2, 3]), { timeout: 2000 });

    await worker.stop();
    await queue.enqueue('count', { n: 4 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(done).toEqual([1, 2, 3]);
  });

  it('keeps going when the queue itself fails for a moment', async () => {
    const queue = createMemoryJobQueue();
    const realClaim = queue.claim.bind(queue);
    let broken = true;
    queue.claim = async (lockMs) => {
      if (broken) throw new Error('database unreachable');
      return realClaim(lockMs);
    };
    const done: string[] = [];
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const worker = startWorker({
      queue,
      logger,
      pollMs: 1,
      handlers: {
        ping: async () => {
          done.push('ping');
        },
      },
    });

    await queue.enqueue('ping', {});
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled(), { timeout: 2000 });
    broken = false;
    await vi.waitFor(() => expect(done).toEqual(['ping']), { timeout: 5000 });
    await worker.stop();
  });
});
