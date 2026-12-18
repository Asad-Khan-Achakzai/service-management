import { config } from '../../config/env';
import { runAsSystem } from '../db/tenant-context';
import { logger } from '../logger';
import { claimJob, completeJob, failJob } from './work-queue';
import type { JobDoc } from './work-queue.model';

/**
 * A job handler. Because a job can run more than once (retry, lease expiry), every
 * handler must be idempotent (plan section 16).
 */
export type JobHandler = (payload: unknown, job: JobDoc & { _id: unknown }) => Promise<void>;

const handlers = new Map<string, JobHandler>();

export function registerJobHandler(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

/** Claim and run at most one job. Returns true if a job was processed. Used by tests. */
export async function processOneJob(): Promise<boolean> {
  const job = await claimJob();
  if (!job) return false;

  const handler = handlers.get(job.type);
  if (!handler) {
    await failJob(job, new Error(`No handler registered for job type "${job.type}"`));
    return true;
  }

  try {
    if (job.companyId) {
      // Tenant jobs run inside their company's context with a named system actor.
      await runAsSystem(job.companyId, job.type, () => handler(job.payload, job));
    } else {
      await handler(job.payload, job);
    }
    await completeJob(job._id);
  } catch (err) {
    logger.error({ err, jobId: String(job._id), type: job.type, attempts: job.attempts }, 'job failed');
    await failJob(job, err);
  }
  return true;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startWorker(): void {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      let guard = 0;
      while ((await processOneJob()) && guard++ < 50) {
        /* keep draining due jobs */
      }
    } catch (err) {
      logger.error({ err }, 'worker tick failed');
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), config.queuePollMs);
  logger.info('work queue worker started');
}

export function stopWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
