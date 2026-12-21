import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnvFile } from '../src/config/load-env';

describe('local env file', () => {
  it('fills missing keys and leaves values the process already has', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vsp-env-'));
    const path = join(dir, '.env');
    writeFileSync(path, 'VSP_ENV_FROM_FILE=from-file\nVSP_ENV_ALREADY=from-file\n# comment\n');
    process.env.VSP_ENV_ALREADY = 'from-process';
    delete process.env.VSP_ENV_FROM_FILE;
    loadEnvFile(path);
    expect(process.env.VSP_ENV_FROM_FILE).toBe('from-file');
    expect(process.env.VSP_ENV_ALREADY).toBe('from-process');
    delete process.env.VSP_ENV_FROM_FILE;
    delete process.env.VSP_ENV_ALREADY;
  });
});
