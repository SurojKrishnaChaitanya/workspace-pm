import { beforeEach, describe, expect, it } from 'vitest';
import type { JobQueue } from '../jobs/queue.js';

/** A clock the tests move by hand, so nothing waits for real time to pass. */
export function createClock(start = new Date('2026-06-01T10:00:00Z')) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}
export type Clock = ReturnType<typeof createClock>;

export interface QueueContext {
  queue: JobQueue;
  clock: Clock;
}

const LOCK = 60_000;
const MINUTE = 60_000;

/** The rules every JobQueue must follow, whatever it is stored in. */
export function describeJobQueueContract(name: string, setup: () => Promise<QueueContext>) {
  describe(`${name} follows the JobQueue contract`, () => {
    let queue: JobQueue;
    let clock: Clock;

    beforeEach(async () => {
      ({ queue, clock } = await setup());
    });

    describe('claiming', () => {
      it('gives back nothing when the queue is empty', async () => {
        expect(await queue.claim(LOCK)).toBeNull();
      });

      it('hands out a job with its data, locked, on its first attempt', async () => {
        const payload = { to: 'a@example.com', nested: { list: [1, 2, 3] } };
        const id = await queue.enqueue('email.send', payload);

        const job = await queue.claim(LOCK);
        expect(job).toMatchObject({
          id,
          type: 'email.send',
          payload,
          status: 'running',
          attempts: 1,
          maxAttempts: 5,
          lastError: null,
        });
        expect(job?.lockedUntil?.getTime()).toBe(clock.now().getTime() + LOCK);
        expect(await queue.counts()).toEqual({ pending: 0, running: 1, dead: 0 });
      });

      it('does not hand out a job before its time', async () => {
        await queue.enqueue('later', {}, { runAt: new Date(clock.now().getTime() + 5 * MINUTE) });
        expect(await queue.claim(LOCK)).toBeNull();

        clock.advance(5 * MINUTE);
        expect((await queue.claim(LOCK))?.type).toBe('later');
      });

      it('hands out the job that is due first', async () => {
        const t = clock.now().getTime();
        await queue.enqueue('second', {}, { runAt: new Date(t - 1 * MINUTE) });
        await queue.enqueue('first', {}, { runAt: new Date(t - 2 * MINUTE) });
        await queue.enqueue('third', {}, { runAt: new Date(t) });

        const order = [];
        for (let i = 0; i < 3; i++) order.push((await queue.claim(LOCK))?.type);
        expect(order).toEqual(['first', 'second', 'third']);
      });

      it('gives one job to exactly one of many workers asking at once', async () => {
        await queue.enqueue('only-one', {});
        const results = await Promise.all(Array.from({ length: 8 }, () => queue.claim(LOCK)));
        expect(results.filter((job) => job !== null)).toHaveLength(1);
      });

      it('gives different jobs to different workers asking at once', async () => {
        for (let i = 0; i < 6; i++) await queue.enqueue('job', { i });
        const results = await Promise.all(Array.from({ length: 6 }, () => queue.claim(LOCK)));
        const ids = results.map((job) => job?.id);
        expect(ids.every(Boolean)).toBe(true);
        expect(new Set(ids).size).toBe(6);
      });

      it('keeps a running job locked, then lets another worker take it over after the lock runs out', async () => {
        await queue.enqueue('crashy', {});
        const first = await queue.claim(LOCK);
        expect(first?.attempts).toBe(1);

        clock.advance(LOCK - 1);
        expect(await queue.claim(LOCK)).toBeNull();

        clock.advance(2);
        const second = await queue.claim(LOCK);
        expect(second?.id).toBe(first?.id);
        expect(second?.attempts).toBe(2);
      });

      it('respects a maximum number of attempts given when enqueuing', async () => {
        await queue.enqueue('picky', {}, { maxAttempts: 2 });
        expect((await queue.claim(LOCK))?.maxAttempts).toBe(2);
      });
    });

    describe('finishing', () => {
      it('removes a completed job', async () => {
        await queue.enqueue('done-soon', {});
        const job = (await queue.claim(LOCK))!;

        expect(await queue.complete(job)).toBe(true);
        expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 0 });
        clock.advance(10 * LOCK);
        expect(await queue.claim(LOCK)).toBeNull();
      });

      it('lets a failed job go back to the queue for later, remembering why', async () => {
        await queue.enqueue('flaky', {});
        const job = (await queue.claim(LOCK))!;
        const retryAt = new Date(clock.now().getTime() + 2 * MINUTE);

        expect(await queue.fail(job, 'provider timed out', retryAt)).toBe(true);
        expect(await queue.counts()).toEqual({ pending: 1, running: 0, dead: 0 });
        expect(await queue.claim(LOCK)).toBeNull();

        clock.advance(2 * MINUTE);
        const again = await queue.claim(LOCK);
        expect(again).toMatchObject({ attempts: 2, lastError: 'provider timed out' });
      });

      it('buries a job that failed for good, and never hands it out again', async () => {
        await queue.enqueue('hopeless', {});
        const job = (await queue.claim(LOCK))!;

        expect(await queue.fail(job, 'rejected', null)).toBe(true);
        expect(await queue.counts()).toEqual({ pending: 0, running: 0, dead: 1 });
        clock.advance(1000 * MINUTE);
        expect(await queue.claim(LOCK)).toBeNull();
      });

      it('ignores a late answer from a worker that lost the job', async () => {
        await queue.enqueue('contested', {});
        const slow = (await queue.claim(LOCK))!;
        clock.advance(LOCK + 1);
        const fast = (await queue.claim(LOCK))!;
        expect(fast.attempts).toBe(2);

        // The slow worker wakes up and reports: both answers must be refused
        expect(await queue.complete(slow)).toBe(false);
        expect(await queue.fail(slow, 'too late', null)).toBe(false);
        expect(await queue.counts()).toEqual({ pending: 0, running: 1, dead: 0 });

        expect(await queue.complete(fast)).toBe(true);
      });

      it('refuses to finish a job twice', async () => {
        await queue.enqueue('once', {});
        const job = (await queue.claim(LOCK))!;
        expect(await queue.complete(job)).toBe(true);
        expect(await queue.complete(job)).toBe(false);
        expect(await queue.fail(job, 'x', null)).toBe(false);
      });
    });
  });
}
