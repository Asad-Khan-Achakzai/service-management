/**
 * Apply attendance and shift migrations.
 *
 *   pnpm --filter @vsp/api migrate:attendance
 */
import { loadEnvFile } from '../src/config/load-env';
import { connectMongo, disconnectMongo } from '../src/core/db/mongo';
import { ensureAttendanceIndexes, runAttendanceMigrations } from '../src/modules/ops/attendance-migrate';

loadEnvFile();

async function main(): Promise<void> {
  await connectMongo();
  await ensureAttendanceIndexes();
  const report = await runAttendanceMigrations();
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectMongo();
  });
