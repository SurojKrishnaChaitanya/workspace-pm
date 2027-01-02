import { Schema, model } from 'mongoose';
import type { JobStatus } from './queue.js';

// GLOBAL model (no tenantPlugin, listed in GLOBAL_MODELS with a reason): the queue is
// infrastructure shared by all workspaces, and a worker has no workspace in scope.
export interface JobDoc {
  type: string;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  lockedUntil: Date | null;
  lastError: string | null;
  /** Set only on dead jobs: MongoDB deletes the job at this moment. */
  expireAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const jobSchema = new Schema<JobDoc>(
  {
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['pending', 'running', 'dead'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, required: true },
    runAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    expireAt: { type: Date },
  },
  { timestamps: true, minimize: false },
);

// "What is due next?": used by every claim
jobSchema.index({ status: 1, runAt: 1 });
// Running jobs whose worker vanished
jobSchema.index({ status: 1, lockedUntil: 1 });
// Dead jobs delete themselves at expireAt
jobSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const JobModel = model<JobDoc>('Job', jobSchema);
