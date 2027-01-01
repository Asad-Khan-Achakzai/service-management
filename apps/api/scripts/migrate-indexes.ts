/**
 * Create missing schema indexes on a fresh database. Never drops indexes.
 *
 *   pnpm --filter @vsp/api migrate:indexes
 *   pnpm --filter @vsp/api migrate:indexes -- --apply
 *
 * Run this after the identity and notification migrations. The API keeps
 * autoIndex disabled, so unique and TTL indexes are not created on startup.
 */
import { config } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/core/db/mongo';
import { applySchemaIndexes, planSchemaIndexes } from '../src/core/db/index-bootstrap';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  await connectMongo();
  const report = apply ? await applySchemaIndexes() : await planSchemaIndexes();
  console.log(JSON.stringify({ database: config.mongoDb, mode: apply ? 'apply' : 'dry-run', ...report }, null, 2));
  if (!apply) {
    console.log('Dry-run only. Re-run with --apply to create missing indexes.');
    return;
  }
  if (Object.keys(report.missing).length) {
    throw new Error('Some schema indexes are still missing after createIndexes()');
  }
}

main()
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(disconnectMongo);
