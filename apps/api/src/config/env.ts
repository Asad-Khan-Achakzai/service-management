import { loadEnvFile } from './load-env';

loadEnvFile();

/** Application configuration, read from the environment once at process start. */

function str(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    return '';
  }
  return v;
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isNaN(n) ? fallback : n;
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  logLevel: string;
  mongoUri: string;
  mongoDb: string;
  webOrigin: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  accessTokenTtlMinutes: number;
  refreshTokenTtlDays: number;
  rateLimitLogin: number;
  outboxPollMs: number;
  queuePollMs: number;
  queueLeaseMs: number;
  uploadDir: string;
  seedPlatformEmail?: string;
  seedPlatformPassword?: string;
}

export const config: AppConfig = {
  nodeEnv: str('NODE_ENV', 'development'),
  get isProduction() {
    return this.nodeEnv === 'production';
  },
  port: int('PORT', 4000),
  logLevel: str('LOG_LEVEL', 'info'),
  mongoUri: str('MONGODB_URI', 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'),
  mongoDb: str('MONGODB_DB', 'service_management'),
  webOrigin: str('WEB_ORIGIN', 'http://localhost:3000'),
  sessionCookieName: str('SESSION_COOKIE_NAME', 'vsp_session'),
  sessionTtlHours: int('SESSION_TTL_HOURS', 12),
  accessTokenTtlMinutes: int('ACCESS_TOKEN_TTL_MINUTES', 15),
  refreshTokenTtlDays: int('REFRESH_TOKEN_TTL_DAYS', 30),
  rateLimitLogin: int('RATE_LIMIT_LOGIN', 20),
  outboxPollMs: int('OUTBOX_POLL_MS', 1000),
  queuePollMs: int('QUEUE_POLL_MS', 1000),
  queueLeaseMs: int('QUEUE_LEASE_MS', 30000),
  uploadDir: str('UPLOAD_DIR', './data/uploads'),
  seedPlatformEmail: process.env.SEED_PLATFORM_EMAIL || undefined,
  seedPlatformPassword: process.env.SEED_PLATFORM_PASSWORD || undefined
};
