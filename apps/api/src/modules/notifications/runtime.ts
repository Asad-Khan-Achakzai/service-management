import { pauseOutboxTypes } from '../../core/outbox/relay';
import { logger } from '../../core/logger';
import { SchemaMigration } from '../ops/attendance-migrate';
import { NOTIFICATION_MIGRATION_KEY } from './migrate';
import { PUBLISH_EVENT } from './publish';

const RECHECK_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let onReady: Array<() => void> = [];
const onStop: Array<() => void> = [];

/** Dispatchers register here so they start only once their collections and indexes exist. */
export function whenNotificationsReady(start: () => void, stop: () => void): void {
  onReady.push(start);
  onStop.push(stop);
}

/**
 * Notifications wait in the outbox until the migration has run, because the unique indexes
 * it creates are what prevents duplicates. Everything else in the API works meanwhile, and
 * the waiting events are delivered within a minute of running the migration.
 */
export async function startNotificationRuntime(): Promise<void> {
  const check = async (): Promise<boolean> => {
    const done = await SchemaMigration.exists({ key: NOTIFICATION_MIGRATION_KEY });
    if (!done) return false;
    pauseOutboxTypes([]);
    for (const start of onReady) start();
    onReady = [];
    logger.info('notification runtime started');
    return true;
  };
  if (await check()) return;
  pauseOutboxTypes([PUBLISH_EVENT]);
  logger.error('Notifications are paused: run `pnpm --filter @vsp/api migrate:notifications --apply` against this database');
  timer = setInterval(() => {
    check()
      .then(ready => {
        if (ready && timer) clearInterval(timer);
      })
      .catch(err => logger.error({ err }, 'notification migration check failed'));
  }, RECHECK_MS);
}

export function stopNotificationRuntime(): void {
  for (const stop of onStop) stop();
  if (timer) clearInterval(timer);
  timer = null;
}
