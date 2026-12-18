import { describe, expect, it } from 'vitest';
import { claimJob, enqueueJob, failJob } from '../src/core/queue/work-queue';
import { Job } from '../src/core/queue/work-queue.model';

describe('work queue (plan section 16)', () => {
  it('lets only one worker claim a given job', async () => {
    await enqueueJob({ type: 'noop' });
    const [a, b] = await Promise.all([claimJob(), claimJob()]);
    const claimed = [a, b].filter(Boolean);
    expect(claimed).toHaveLength(1);
  });

  it('reclaims a job whose processing lease expired (crash recovery)', async () => {
    await enqueueJob({ type: 'noop' });
    const first = await claimJob(10); // 10ms lease
    expect(first).not.toBeNull();
    await new Promise(r => setTimeout(r, 40));
    const second = await claimJob();
    expect(second).not.toBeNull();
    expect(String(second!._id)).toBe(String(first!._id));
    expect(second!.attempts).toBe(2);
  });

  it('marks a job dead after exhausting attempts', async () => {
    await enqueueJob({ type: 'noop', maxAttempts: 2 });

    let job = await claimJob();
    await failJob(job!, new Error('fail 1'));
    let doc = await Job.findById(job!._id).lean();
    expect(doc!.status).toBe('queued');

    // Make it due again, then fail a final time.
    await Job.updateOne({ _id: job!._id }, { $set: { runAt: new Date(Date.now() - 1000) } });
    job = await claimJob();
    await failJob(job!, new Error('fail 2'));
    doc = await Job.findById(job!._id).lean();
    expect(doc!.status).toBe('dead');
    expect(doc!.lastError).toBe('fail 2');
  });

  it('ignores a duplicate dedupKey', async () => {
    await enqueueJob({ type: 'noop', dedupKey: 'k1' });
    await enqueueJob({ type: 'noop', dedupKey: 'k1' });
    expect(await Job.countDocuments({ dedupKey: 'k1' })).toBe(1);
  });
});
