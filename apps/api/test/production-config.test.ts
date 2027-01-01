import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const apiRoot = resolve(__dirname, '..');

function loadProductionEnv(extra: Record<string, string>): { status: number | null; stderr: string; stdout: string } {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', "import './src/config/env.ts'"],
    {
      cwd: apiRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MONGODB_URI: '',
        MONGODB_DB: '',
        WEB_ORIGIN: '',
        MEDIA_STORAGE_PROVIDER: '',
        R2_ACCOUNT_ID: '',
        R2_ENDPOINT: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET: '',
        ...extra
      }
    }
  );
  return { status: result.status, stderr: result.stderr, stdout: result.stdout };
}

describe('production configuration', () => {
  it('refuses a missing Atlas URI', () => {
    const result = loadProductionEnv({});
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/MONGODB_URI|MEDIA_STORAGE_PROVIDER/);
  });

  it('refuses a local MongoDB URI', () => {
    const result = loadProductionEnv({
      MONGODB_URI: 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true',
      MONGODB_DB: 'service_management',
      WEB_ORIGIN: 'https://app.example.com',
      MEDIA_STORAGE_PROVIDER: 'r2',
      R2_ACCOUNT_ID: 'acct',
      R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'vps'
    });
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/local MongoDB/);
  });

  it('refuses local disk storage', () => {
    const result = loadProductionEnv({
      MONGODB_URI: 'mongodb+srv://cluster.example.net/service_management',
      MONGODB_DB: 'service_management',
      WEB_ORIGIN: 'https://app.example.com',
      MEDIA_STORAGE_PROVIDER: 'local',
      R2_BUCKET: 'vps'
    });
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/MEDIA_STORAGE_PROVIDER=r2/);
  });

  it('refuses a missing R2 bucket credential set', () => {
    const result = loadProductionEnv({
      MONGODB_URI: 'mongodb+srv://cluster.example.net/service_management',
      MONGODB_DB: 'service_management',
      WEB_ORIGIN: 'https://app.example.com',
      MEDIA_STORAGE_PROVIDER: 'r2'
    });
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/R2_/);
  });

  it('accepts a complete production Atlas and R2 configuration', () => {
    const result = loadProductionEnv({
      MONGODB_URI: 'mongodb+srv://cluster.example.net/service_management',
      MONGODB_DB: 'service_management',
      WEB_ORIGIN: 'https://app.example.com',
      MEDIA_STORAGE_PROVIDER: 'r2',
      R2_ACCOUNT_ID: 'acct',
      R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'vps',
      R2_REGION: 'auto'
    });
    expect(result.status, result.stderr).toBe(0);
  });
});
