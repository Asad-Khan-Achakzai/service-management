import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./test/setup.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    // One in-memory replica set is started per test file; run files in a single
    // fork so the mongod binary is reused and heavy processes do not run in parallel.
    pool: 'forks',
    poolOptions: {
      forks: { singleFork: true }
    }
  }
});
