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

function present(name: string): boolean {
  const v = process.env[name];
  return v !== undefined && v !== '';
}

function isLocalMongoUri(uri: string): boolean {
  return /localhost|127\.0\.0\.1|\[::1\]/i.test(uri);
}

export type MediaStorageProvider = 'local' | 'r2';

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
  /** Ordinary phone notifications. Off until Expo and Firebase/APNs credentials exist. */
  pushEnabled: boolean;
  /** Urgent offer alerts. Requires `pushEnabled`. */
  offerAlertsEnabled: boolean;
  /** Only needed when enhanced push security is switched on in the Expo project. */
  expoAccessToken: string;
  uploadDir: string;
  mediaStorageProvider: MediaStorageProvider;
  r2AccountId: string;
  r2Endpoint: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
  r2Region: string;
  seedPlatformEmail?: string;
  seedPlatformPassword?: string;
}

function readStorageProvider(isProduction: boolean): MediaStorageProvider {
  const raw = str('MEDIA_STORAGE_PROVIDER', isProduction ? '' : 'local');
  if (raw === 'r2' || raw === 'local') return raw;
  throw new Error('MEDIA_STORAGE_PROVIDER must be local or r2');
}

function assertProductionConfig(input: {
  mongoUri: string;
  mongoDb: string;
  webOrigin: string;
  mediaStorageProvider: MediaStorageProvider;
  r2AccountId: string;
  r2Endpoint: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
}): void {
  if (!present('MONGODB_URI') || !input.mongoUri) {
    throw new Error('Production requires MONGODB_URI');
  }
  if (isLocalMongoUri(input.mongoUri)) {
    throw new Error('Production must not use a local MongoDB URI');
  }
  if (!present('MONGODB_DB') || input.mongoDb !== 'service_management') {
    throw new Error('Production requires MONGODB_DB=service_management');
  }
  if (!present('WEB_ORIGIN') || !input.webOrigin) {
    throw new Error('Production requires WEB_ORIGIN');
  }
  if (input.mediaStorageProvider !== 'r2') {
    throw new Error('Production requires MEDIA_STORAGE_PROVIDER=r2');
  }
  if (!input.r2AccessKeyId || !input.r2SecretAccessKey || !input.r2Bucket) {
    throw new Error('Production requires R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET');
  }
  if (!input.r2Endpoint && !input.r2AccountId) {
    throw new Error('Production requires R2_ENDPOINT or R2_ACCOUNT_ID');
  }
  if (input.r2Bucket !== 'vps') {
    throw new Error('Production requires R2_BUCKET=vps');
  }
}

const nodeEnv = str('NODE_ENV', 'development');
const isProduction = nodeEnv === 'production';
const mediaStorageProvider = readStorageProvider(isProduction);

export const config: AppConfig = {
  nodeEnv,
  get isProduction() {
    return this.nodeEnv === 'production';
  },
  port: int('PORT', 4000),
  logLevel: str('LOG_LEVEL', 'info'),
  mongoUri: str('MONGODB_URI', isProduction ? '' : 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'),
  mongoDb: str('MONGODB_DB', 'service_management'),
  webOrigin: str('WEB_ORIGIN', isProduction ? '' : 'http://localhost:3000'),
  sessionCookieName: str('SESSION_COOKIE_NAME', 'vsp_session'),
  sessionTtlHours: int('SESSION_TTL_HOURS', 12),
  accessTokenTtlMinutes: int('ACCESS_TOKEN_TTL_MINUTES', 15),
  refreshTokenTtlDays: int('REFRESH_TOKEN_TTL_DAYS', 30),
  rateLimitLogin: int('RATE_LIMIT_LOGIN', 20),
  outboxPollMs: int('OUTBOX_POLL_MS', 1000),
  queuePollMs: int('QUEUE_POLL_MS', 1000),
  queueLeaseMs: int('QUEUE_LEASE_MS', 30000),
  pushEnabled: str('PUSH_ENABLED') === 'true',
  offerAlertsEnabled: str('PUSH_ENABLED') === 'true' && str('OFFER_ALERTS_ENABLED') === 'true',
  expoAccessToken: str('EXPO_ACCESS_TOKEN'),
  uploadDir: str('UPLOAD_DIR', './data/uploads'),
  mediaStorageProvider,
  r2AccountId: str('R2_ACCOUNT_ID'),
  r2Endpoint: str('R2_ENDPOINT'),
  r2AccessKeyId: str('R2_ACCESS_KEY_ID'),
  r2SecretAccessKey: str('R2_SECRET_ACCESS_KEY'),
  r2Bucket: str('R2_BUCKET'),
  r2Region: str('R2_REGION', 'auto'),
  seedPlatformEmail: process.env.SEED_PLATFORM_EMAIL || undefined,
  seedPlatformPassword: process.env.SEED_PLATFORM_PASSWORD || undefined
};

if (isProduction) {
  assertProductionConfig(config);
}

export function r2Configured(): boolean {
  return Boolean(config.r2AccessKeyId && config.r2SecretAccessKey && config.r2Bucket && (config.r2Endpoint || config.r2AccountId));
}
