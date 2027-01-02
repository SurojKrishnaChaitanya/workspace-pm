/**
 * A small job queue: work that should happen soon, but not inside the request that asked for it
 * (sending an email, for example). Jobs live in MongoDB, so a restart loses nothing.
 *
 * Life of a job:  pending --claim--> running --complete--> (deleted)
 *                                       |--fail, will retry--> pending (later)
 *                                       |--fail, out of tries--> dead (kept for a few days to inspect)
 */
export type JobStatus = 'pending' | 'running' | 'dead';

export interface JobRecord {
  id: string;
  type: string;
  payload: unknown;
  status: JobStatus;
  /** How many times a worker has started it, including the current run. */
  attempts: number;
  maxAttempts: number;
  /** Not claimable before this moment. */
  runAt: Date;
  /** While running: the moment another worker may take it over (the first worker probably crashed). */
  lockedUntil: Date | null;
  lastError: string | null;
  createdAt: Date;
}

export interface EnqueueOptions {
  /** Start no earlier than this. Default: now. */
  runAt?: Date;
  maxAttempts?: number;
}

export const DEFAULT_MAX_ATTEMPTS = 5;
/** Dead jobs are deleted by MongoDB this long after they die. */
export const DEAD_JOB_TTL_DAYS = 7;

export interface JobQueue {
  enqueue(type: string, payload: unknown, options?: EnqueueOptions): Promise<string>;

  /**
   * Takes the next job that is due, or a running one whose lock has run out, and locks it for
   * `lockMs`. Safe to call from many workers at once: each job goes to exactly one of them.
   */
  claim(lockMs: number): Promise<JobRecord | null>;

  /** Marks the job done and removes it. False if this worker no longer holds it. */
  complete(job: JobRecord): Promise<boolean>;

  /**
   * Records a failed run. With `retryAt` the job goes back to pending for that time; with null
   * it is dead. False if this worker no longer holds the job (someone else took it over).
   */
  fail(job: JobRecord, error: string, retryAt: Date | null): Promise<boolean>;

  /** For monitoring and tests. */
  counts(): Promise<Record<JobStatus, number>>;
}

/** A handler throws this when trying again cannot help (bad address, rejected API key). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}
