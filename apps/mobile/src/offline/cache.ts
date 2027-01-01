import { CACHE_TTL_MS, cacheFreshness } from './logic';
import { offlineScope, openOfflineDb } from './db';
import { openSensitive, sealSensitive } from './crypto';

const SENSITIVE_TYPES = new Set(['customer', 'driverAccount', 'breadcrumb', 'selfie']);

export async function writeCache(entityType: string, id: string, payload: unknown): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  const sensitive = SENSITIVE_TYPES.has(entityType);
  const raw = JSON.stringify(payload);
  const stored = sensitive ? await sealSensitive(raw) : raw;
  await db.runAsync(
    `INSERT OR REPLACE INTO cache_entities (companyId, userId, entityType, id, payload, fetchedAt, sensitive)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    scope.companyId,
    scope.userId,
    entityType,
    id,
    stored,
    new Date().toISOString(),
    sensitive ? 1 : 0
  );
}

export async function readCache<T>(entityType: string, id: string): Promise<{ data: T; fetchedAt: string; stale: boolean } | null> {
  const scope = offlineScope();
  if (!scope) return null;
  const db = await openOfflineDb();
  const row = await db.getFirstAsync<{ payload: string; fetchedAt: string; sensitive: number }>(
    `SELECT payload, fetchedAt, sensitive FROM cache_entities
     WHERE companyId = ? AND userId = ? AND entityType = ? AND id = ?`,
    scope.companyId,
    scope.userId,
    entityType,
    id
  );
  if (!row) return null;
  const raw = row.sensitive ? await openSensitive(row.payload) : row.payload;
  if (raw == null) return null;
  const ttl = CACHE_TTL_MS[entityType] ?? 60_000;
  return { data: JSON.parse(raw) as T, fetchedAt: row.fetchedAt, stale: cacheFreshness(row.fetchedAt, ttl).stale };
}

export async function readCacheList<T>(entityType: string): Promise<{ data: T; fetchedAt: string; stale: boolean } | null> {
  return readCache<T>(entityType, '_list');
}

export async function writeCacheList(entityType: string, payload: unknown): Promise<void> {
  await writeCache(entityType, '_list', payload);
}

export async function cachedFetch<T>(entityType: string, id: string, loader: () => Promise<T>): Promise<T> {
  try {
    const data = await loader();
    await writeCache(entityType, id, data);
    return data;
  } catch (error) {
    const cached = await readCache<T>(entityType, id);
    if (cached) return cached.data;
    throw error;
  }
}

export async function cachedFetchList<T>(entityType: string, loader: () => Promise<T>): Promise<T> {
  return cachedFetch(entityType, '_list', loader);
}

export async function evictCache(entityType: string, id: string): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  await db.runAsync(
    'DELETE FROM cache_entities WHERE companyId = ? AND userId = ? AND entityType = ? AND id = ?',
    scope.companyId,
    scope.userId,
    entityType,
    id
  );
}

export async function writeKv(key: string, value: unknown): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO kv (companyId, userId, key, value) VALUES (?, ?, ?, ?)',
    scope.companyId,
    scope.userId,
    key,
    JSON.stringify(value)
  );
}

export async function readKv<T>(key: string): Promise<T | null> {
  const scope = offlineScope();
  if (!scope) return null;
  const db = await openOfflineDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM kv WHERE companyId = ? AND userId = ? AND key = ?',
    scope.companyId,
    scope.userId,
    key
  );
  if (!row) return null;
  return JSON.parse(row.value) as T;
}
