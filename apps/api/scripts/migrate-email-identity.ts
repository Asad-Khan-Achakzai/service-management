/**
 * Dry-run or apply the global email identity migration.
 *
 *   pnpm --filter @vsp/api migrate:identity
 *   pnpm --filter @vsp/api migrate:identity -- --apply
 *
 * The default run writes nothing. Apply only after a mongodump and a clean dry-run.
 */
import { loadEnvFile } from '../src/config/load-env';
import { connectMongo, disconnectMongo } from '../src/core/db/mongo';
import { applyIdentityMigration, scanIdentity, scanIsBlocking } from '../src/modules/access/email-migration';

loadEnvFile();

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  await connectMongo();
  const scan = await scanIdentity();
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', scan }, null, 2));
  if (scanIsBlocking(scan)) {
    throw new Error('Dry-run found collisions, invalid emails, or users on retired roles');
  }
  if (!apply) {
    console.log('Dry-run clean. Re-run with --apply after a mongodump backup.');
    return;
  }
  const after = await applyIdentityMigration();
  console.log(JSON.stringify({ mode: 'applied', scan: after }, null, 2));
}

main()
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectMongo();
  });
