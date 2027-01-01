import { randomUUID } from 'node:crypto';
import type { ClientSession, Types } from 'mongoose';
import { config } from '../../config/env';
import { isDuplicateKeyError } from '../errors';
import { Job, type JobDoc } from './work-queue.model';

export interface EnqueueInput {
  type: string;
  companyId?: Types.ObjectId | string | null;
  payload?: unknown;
  runAt?: Date;
  maxAttempts?: number;
  /** When set, a second enqueue with the same key is ignored (returns the existing job). */
  dedupKey?: string;
}

/**
 * Enqueue a job. When caused by a business change, pass the transaction `session` so the
 * job is inserted in the same commit (plan section 16). A duplicate `dedupKey` is a
 * no-op, which is how scheduler ticks avoid enqueuing the same run twice.
 */
const indexesReady = Job.init();

/**
 * Finish job collection/index setup before any transaction enqueues a job.
 * Tests reconnect to a fresh database per file, so this rebuilds indexes on the
 * current connection instead of trusting the first `Job.init()` result.
 */
export async function ensureJobIndexes(): Promise<void> {
  await indexesReady.catch(() => undefined);
  await Job.createCollection();
  await Job.ensureIndexes();
}

export async function enqueueJob(input: EnqueueInput, session?: ClientSession): Promise<void> {
  await indexesReady;
  const doc: Partial<JobDoc> = {
    type: input.type,
    companyId: (input.companyId as Types.ObjectId) ?? null,
    payload: input.payload,
    runAt: input.runAt ?? new Date(),
    status: 'queued',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 5,
    lockedBy: null,
    lockedUntil: null,
    lastError: null,
    lastAttemptedAt: null,
    result: null,
    finishedAt: null,
    createdAt: new Date()
  };
  if (input.dedupKey) doc.dedupKey = input.dedupKey;
  try {
    await Job.create([doc] as any, session ? { session } : undefined);
  } catch (err) {
    if (input.dedupKey && isDuplicateKeyError(err)) return;
    throw err;
  }
}

const CLAIMER_ID = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;

/**
 * Atomically claim one due job. A `queued` job that is due, or a `running` job whose
 * lease expired (its worker crashed), becomes `running` with a fresh lease and an
 * incremented attempt count. Two workers can never claim the same job (plan section 16).
 */
export async function claimJob(leaseMs = config.queueLeaseMs): Promise<(JobDoc & { _id: unknown }) | null> {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + leaseMs);
  const claimed = await Job.findOneAndUpdate(
    {
      runAt: { $lte: now },
      $or: [
        { status: 'queued' },
        { status: 'running', lockedUntil: { $lt: now } }
      ]
    },
    {
      $set: { status: 'running', lockedBy: CLAIMER_ID, lockedUntil, lastAttemptedAt: now },
      $inc: { attempts: 1 }
    },
    { sort: { runAt: 1, _id: 1 }, new: true }
  );
  if (claimed && claimed.attempts > claimed.maxAttempts) {
    // Its worker crashed on every allowed attempt, so `failJob` never ran. Stop repeating the crash.
    await Job.updateOne({ _id: claimed._id, lockedBy: CLAIMER_ID }, { $set: { status: 'dead', lastError: claimed.lastError ?? 'The worker stopped during every attempt', lockedBy: null, lockedUntil: null, finishedAt: now } });
    return claimJob(leaseMs);
  }
  return claimed as (JobDoc & { _id: unknown }) | null;
}

export async function completeJob(id: unknown): Promise<void> {
  await Job.updateOne(
    { _id: id },
    { $set: { status: 'succeeded', finishedAt: new Date(), lockedBy: null, lockedUntil: null } }
  );
}

/** Exponential backoff with jitter: 30s, 2m, 10m, 1h, 6h (capped). */
export function backoffMs(attempts: number): number {
  const steps = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];
  const base = steps[Math.min(attempts - 1, steps.length - 1)] ?? steps[steps.length - 1]!;
  const jitter = Math.floor(Math.random() * Math.min(base * 0.2, 30_000));
  return base + jitter;
}

/** Record a failure: requeue with backoff, or mark dead once attempts are exhausted. */
export async function failJob(job: JobDoc & { _id: unknown }, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  if (job.attempts >= job.maxAttempts) {
    await Job.updateOne(
      { _id: job._id },
      { $set: { status: 'dead', lastError: message, lockedBy: null, lockedUntil: null, finishedAt: new Date() } }
    );
  } else {
    await Job.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'queued',
          lastError: message,
          lockedBy: null,
          lockedUntil: null,
          runAt: new Date(Date.now() + backoffMs(job.attempts))
        }
      }
    );
  }
}
