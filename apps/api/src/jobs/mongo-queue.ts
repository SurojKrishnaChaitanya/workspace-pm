import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { JobModel } from './models.js';
import type { JobDoc } from './models.js';
import { DEAD_JOB_TTL_DAYS, DEFAULT_MAX_ATTEMPTS } from './queue.js';
import type { JobQueue, JobRecord } from './queue.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toJob(doc: WithId<JobDoc>): JobRecord {
  return {
    id: doc._id.toString(),
    type: doc.type,
    payload: doc.payload,
    status: doc.status,
    attempts: doc.attempts,
    maxAttempts: doc.maxAttempts,
    runAt: doc.runAt,
    lockedUntil: doc.lockedUntil,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
  };
}

export async function initJobModels(): Promise<void> {
  await JobModel.init();
}

/** `now` is injectable so tests can move time instead of waiting. */
export function createMongoJobQueue(options: { now?: () => Date } = {}): JobQueue {
  const now = options.now ?? (() => new Date());

  return {
    async enqueue(type, payload, opts = {}) {
      const doc = await JobModel.create({
        type,
        payload,
        status: 'pending',
        maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        runAt: opts.runAt ?? now(),
      });
      return doc._id.toString();
    },

    async claim(lockMs) {
      const at = now();
      // One atomic step: find a due job and lock it. Two workers can never get the same one.
      const doc = await JobModel.findOneAndUpdate(
        {
          $or: [
            { status: 'pending', runAt: { $lte: at } },
            { status: 'running', lockedUntil: { $lt: at } },
          ],
        },
        {
          $set: { status: 'running', lockedUntil: new Date(at.getTime() + lockMs) },
          $inc: { attempts: 1 },
        },
        { sort: { runAt: 1, _id: 1 }, new: true },
      ).lean();
      return doc ? toJob(doc as WithId<JobDoc>) : null;
    },

    async complete(job) {
      if (!mongoose.isValidObjectId(job.id)) return false;
      // Only the worker that still holds this run (same attempt number) may finish it
      const result = await JobModel.deleteOne({
        _id: job.id,
        status: 'running',
        attempts: job.attempts,
      });
      return result.deletedCount > 0;
    },

    async fail(job, error, retryAt) {
      if (!mongoose.isValidObjectId(job.id)) return false;
      const change = retryAt
        ? { status: 'pending', runAt: retryAt, lockedUntil: null, lastError: error }
        : {
            status: 'dead',
            lockedUntil: null,
            lastError: error,
            expireAt: new Date(now().getTime() + DEAD_JOB_TTL_DAYS * 24 * 60 * 60 * 1000),
          };
      const result = await JobModel.updateOne(
        { _id: job.id, status: 'running', attempts: job.attempts },
        { $set: change },
      );
      return result.matchedCount > 0;
    },

    async counts() {
      const [pending, running, dead] = await Promise.all([
        JobModel.countDocuments({ status: 'pending' }),
        JobModel.countDocuments({ status: 'running' }),
        JobModel.countDocuments({ status: 'dead' }),
      ]);
      return { pending, running, dead };
    },
  };
}
