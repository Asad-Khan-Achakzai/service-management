import { logger } from '../logger';

/**
 * Periodic tasks. A scheduled task must NOT run an unscoped business query; it lists
 * active companies and enqueues one job per company, deduplicated by job type and period
 * (plan sections 13 and 16). Business schedules (offer timeouts, expiry alerts, recurring
 * expenses, auto check-out, summary rebuilds, integrity run) are registered in later phases.
 */
export interface ScheduledTask {
  name: string;
  everyMs: number;
  run: () => Promise<void>;
}

const tasks: ScheduledTask[] = [];
const timers: NodeJS.Timeout[] = [];

export function registerScheduledTask(task: ScheduledTask): void {
  tasks.push(task);
}

export function startScheduler(): void {
  for (const task of tasks) {
    const run = () => {
      task.run().catch(err => logger.error({ err, task: task.name }, 'scheduled task failed'));
    };
    run();
    const timer = setInterval(run, task.everyMs);
    timers.push(timer);
  }
  if (tasks.length > 0) logger.info({ count: tasks.length }, 'scheduler started');
}

export function stopScheduler(): void {
  while (timers.length > 0) {
    const timer = timers.pop();
    if (timer) clearInterval(timer);
  }
}
