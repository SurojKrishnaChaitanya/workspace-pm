import type { Logger } from '../lib/logger.js';
import { PermanentJobError } from './queue.js';
import type { JobQueue, JobRecord } from './queue.js';

/** Does the work. Throw to say it failed; throw PermanentJobError to say trying again is pointless. */
export type JobHandler = (payload: unknown, job: JobRecord) => Promise<void>;

/**
 * How long to wait before the next try: 30 seconds, 2 minutes, 8 minutes, 32 minutes, then an
 * hour at most. `attempt` is the number of the run that just failed (1 for the first).
 */
export function retryDelayMs(attempt: number): number {
  return Math.min(30_000 * 4 ** (attempt - 1), 60 * 60_000);
}

export interface RunDeps {
  queue: JobQueue;
  handlers: Record<string, JobHandler>;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  now?: () => Date;
  /** How long a worker may hold a job before another may take it over. */
  lockMs?: number;
  /** A handler that takes longer than this counts as failed (and is retried). */
  handlerTimeoutMs?: number;
}

export type RunResult = 'idle' | 'done' | 'retry' | 'dead';

const DEFAULT_LOCK_MS = 60_000;
const DEFAULT_HANDLER_TIMEOUT_MS = 30_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Takes one due job and runs it. The payload is NEVER logged: for emails it holds the
 * sign-in and reset links, which are credentials.
 */
export async function runNextJob(deps: RunDeps): Promise<RunResult> {
  const { queue, handlers, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const job = await queue.claim(deps.lockMs ?? DEFAULT_LOCK_MS);
  if (!job) return 'idle';

  const info = { jobId: job.id, type: job.type, attempt: job.attempts };

  // A job whose worker keeps crashing would otherwise be retried forever
  if (job.attempts > job.maxAttempts) {
    await queue.fail(job, 'Gave up: too many attempts (the worker kept stopping mid-job)', null);
    logger.error(info, 'Job abandoned after too many attempts');
    return 'dead';
  }

  const handler = handlers[job.type];
  if (!handler) {
    await queue.fail(job, `No handler for job type "${job.type}"`, null);
    logger.error(info, 'Job has no handler');
    return 'dead';
  }

  try {
    await withTimeout(
      handler(job.payload, job),
      deps.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    const permanent = err instanceof PermanentJobError;

    if (permanent || job.attempts >= job.maxAttempts) {
      await queue.fail(job, message, null);
      logger.error({ ...info, error: message, permanent }, 'Job failed for good');
      return 'dead';
    }

    const retryAt = new Date(now().getTime() + retryDelayMs(job.attempts));
    await queue.fail(job, message, retryAt);
    logger.warn({ ...info, error: message, retryAt }, 'Job failed, will retry');
    return 'retry';
  }

  // If the lock ran out meanwhile and someone else took over, this is refused: fine
  await queue.complete(job);
  logger.info(info, 'Job done');
  return 'done';
}

export interface WorkerOptions extends RunDeps {
  /** Pause between checks when there is nothing to do. */
  pollMs?: number;
}

export interface Worker {
  /** Stops taking new jobs and waits for the current one to finish. */
  stop(): Promise<void>;
}

export function startWorker(options: WorkerOptions): Worker {
  const pollMs = options.pollMs ?? 1000;
  let stopping = false;
  let wake: (() => void) | undefined;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const loop = (async () => {
    let failures = 0;
    while (!stopping) {
      try {
        const result = await runNextJob(options);
        failures = 0;
        // More may be waiting: go straight on. Nothing due: rest a little.
        if (result === 'idle') await sleep(pollMs);
      } catch (err) {
        // The database is unreachable, most likely. Back off instead of hammering it.
        failures += 1;
        options.logger.error({ err }, 'Worker could not reach the queue');
        await sleep(Math.min(pollMs * 2 ** failures, 30_000));
      }
    }
  })();

  options.logger.info({ pollMs }, 'Job worker started');

  return {
    async stop() {
      stopping = true;
      wake?.();
      await loop;
      options.logger.info('Job worker stopped');
    },
  };
}
