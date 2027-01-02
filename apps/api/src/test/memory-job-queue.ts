import { DEAD_JOB_TTL_DAYS, DEFAULT_MAX_ATTEMPTS } from '../jobs/queue.js';
import type { JobQueue, JobRecord } from '../jobs/queue.js';

/** The same rules as the MongoDB queue, in memory. Both must pass job-queue-contract.ts. */
export function createMemoryJobQueue(options: { now?: () => Date } = {}): JobQueue {
  const now = options.now ?? (() => new Date());
  const jobs = new Map<string, JobRecord & { seq: number; expireAt?: Date }>();
  let seq = 0;

  const copy = (job: JobRecord): JobRecord => structuredClone(job);

  function purgeExpired() {
    for (const [id, job] of jobs) {
      if (job.expireAt && job.expireAt.getTime() <= now().getTime()) jobs.delete(id);
    }
  }

  return {
    async enqueue(type, payload, opts = {}) {
      seq += 1;
      const id = `job-${seq}`;
      jobs.set(id, {
        id,
        type,
        payload: structuredClone(payload),
        status: 'pending',
        attempts: 0,
        maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        runAt: opts.runAt ?? now(),
        lockedUntil: null,
        lastError: null,
        createdAt: now(),
        seq,
      });
      return id;
    },

    async claim(lockMs) {
      purgeExpired();
      const at = now().getTime();
      const due = [...jobs.values()]
        .filter(
          (job) =>
            (job.status === 'pending' && job.runAt.getTime() <= at) ||
            (job.status === 'running' &&
              job.lockedUntil !== null &&
              job.lockedUntil.getTime() < at),
        )
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.seq - b.seq)[0];
      if (!due) return null;

      due.status = 'running';
      due.lockedUntil = new Date(at + lockMs);
      due.attempts += 1;
      return copy(due);
    },

    async complete(job) {
      const held = jobs.get(job.id);
      if (!held || held.status !== 'running' || held.attempts !== job.attempts) return false;
      jobs.delete(job.id);
      return true;
    },

    async fail(job, error, retryAt) {
      const held = jobs.get(job.id);
      if (!held || held.status !== 'running' || held.attempts !== job.attempts) return false;
      held.lockedUntil = null;
      held.lastError = error;
      if (retryAt) {
        held.status = 'pending';
        held.runAt = retryAt;
      } else {
        held.status = 'dead';
        held.expireAt = new Date(now().getTime() + DEAD_JOB_TTL_DAYS * 24 * 60 * 60 * 1000);
      }
      return true;
    },

    async counts() {
      purgeExpired();
      const all = [...jobs.values()];
      const count = (status: JobRecord['status']) => all.filter((j) => j.status === status).length;
      return { pending: count('pending'), running: count('running'), dead: count('dead') };
    },
  };
}
