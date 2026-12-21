import { Schema, type Types } from 'mongoose';
import { JobStatus } from '@vsp/shared';
import { globalModel } from '../db/tenant-plugin';

export interface JobDoc {
  type: string;
  companyId: Types.ObjectId | null;
  payload?: unknown;
  runAt: Date;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedUntil: Date | null;
  dedupKey: string | null;
  lastError: string | null;
  lastAttemptedAt: Date | null;
  result: unknown;
  finishedAt: Date | null;
  createdAt: Date;
}

const jobSchema = new Schema<JobDoc>(
  {
    type: { type: String, required: true },
    companyId: { type: Schema.Types.ObjectId, default: null },
    payload: { type: Schema.Types.Mixed },
    runAt: { type: Date, required: true, default: () => new Date() },
    status: { type: String, required: true, default: JobStatus.Queued },
    attempts: { type: Number, required: true, default: 0 },
    maxAttempts: { type: Number, required: true, default: 5 },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    dedupKey: { type: String },
    lastError: { type: String, default: null },
    lastAttemptedAt: { type: Date, default: null },
    result: { type: Schema.Types.Mixed, default: null },
    finishedAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() }
  },
  { versionKey: false }
);

jobSchema.index({ status: 1, runAt: 1 });
// Deduplication: at most one live job per dedupKey. Sparse so null keys do not collide.
jobSchema.index({ dedupKey: 1 }, { unique: true, sparse: true });

export const Job = globalModel<JobDoc>('Job', jobSchema);
