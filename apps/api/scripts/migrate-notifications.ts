/**
 * Prepare a database for the notification system: indexes, categories, outbox retention
 * and the services.view permission.
 *
 *   pnpm --filter @vsp/api migrate:notifications             report only, writes nothing
 *   pnpm --filter @vsp/api migrate:notifications --apply     make the changes
 *   pnpm --filter @vsp/api migrate:notifications --verify    exit 1 unless complete
 */
import { config } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/core/db/mongo';
import { applyNotificationMigration, planNotificationMigration, verifyNotificationMigration } from '../src/modules/notifications/migrate';

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  const unknown = args.filter(arg => arg !== '--apply' && arg !== '--verify');
  if (unknown.length || args.length > 1) throw new Error('Use no option, --apply or --verify');
  await connectMongo();
  const report = args[0] === '--apply' ? await applyNotificationMigration() : args[0] === '--verify' ? await verifyNotificationMigration() : await planNotificationMigration();
  console.log(JSON.stringify({ database: config.mongoDb, ...report }, null, 2));
  if (args[0] === '--verify' && !report.complete) process.exitCode = 1;
}

main()
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(disconnectMongo);
