import * as SQLite from 'expo-sqlite';
import { pendingBelongsTo } from './logic';

export type Scope = { userId: string; companyId: string };

const DB_NAME = 'vsp-offline.db';
const SCHEMA_VERSION = 3;

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let currentScope: Scope | null = null;

export function setOfflineScope(scope: Scope | null): void {
  currentScope = scope;
}

export function offlineScope(): Scope | null {
  return currentScope;
}

async function migrate(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      appliedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cache_entities (
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      entityType TEXT NOT NULL,
      id TEXT NOT NULL,
      payload TEXT NOT NULL,
      fetchedAt TEXT NOT NULL,
      sensitive INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (companyId, userId, entityType, id)
    );
    CREATE TABLE IF NOT EXISTS outbox_core (
      id TEXT PRIMARY KEY NOT NULL,
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      kind TEXT NOT NULL,
      path TEXT NOT NULL,
      method TEXT NOT NULL,
      idempotencyKey TEXT,
      clientOpId TEXT NOT NULL,
      entityId TEXT,
      body TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      nextAttemptAt TEXT,
      lastError TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox_media (
      id TEXT PRIMARY KEY NOT NULL,
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      parentOpId TEXT,
      category TEXT NOT NULL,
      localUri TEXT NOT NULL,
      mime TEXT NOT NULL,
      attachmentId TEXT,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      sensitive INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (companyId, userId, key)
    );
    CREATE TABLE IF NOT EXISTS breadcrumbs (
      id TEXT PRIMARY KEY NOT NULL,
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy REAL,
      recordedAt TEXT NOT NULL,
      sealed INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS location_outbox (
      clientPointId TEXT PRIMARY KEY NOT NULL,
      companyId TEXT NOT NULL,
      userId TEXT NOT NULL,
      trackingSessionId TEXT,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy REAL,
      heading REAL,
      speed REAL,
      recordedAt TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      source TEXT NOT NULL,
      deviceHealth TEXT,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);
  const applied = await db.getFirstAsync<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1');
  if (!applied) {
    await db.runAsync('INSERT INTO schema_migrations (version, appliedAt) VALUES (?, ?)', 1, new Date().toISOString());
  }
  const current = applied?.version ?? 1;
  if (current < 2) {
    const columns = [
      'clientUploadId TEXT',
      'kind TEXT',
      'originalName TEXT',
      'byteSize INTEGER',
      'durationMs INTEGER',
      'recordingState TEXT',
      'serviceId TEXT',
      'progress INTEGER'
    ];
    for (const column of columns) {
      await db.execAsync(`ALTER TABLE outbox_media ADD COLUMN ${column}`).catch(() => undefined);
    }
    await db.runAsync('INSERT OR REPLACE INTO schema_migrations (version, appliedAt) VALUES (?, ?)', 2, new Date().toISOString());
  }
  const afterMedia = (await db.getFirstAsync<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'))?.version ?? 1;
  if (afterMedia < 3) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS location_outbox (
        clientPointId TEXT PRIMARY KEY NOT NULL,
        companyId TEXT NOT NULL,
        userId TEXT NOT NULL,
        trackingSessionId TEXT,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        accuracy REAL,
        heading REAL,
        speed REAL,
        recordedAt TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        source TEXT NOT NULL,
        deviceHealth TEXT,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        lastError TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
    `);
    await db.runAsync('INSERT OR REPLACE INTO schema_migrations (version, appliedAt) VALUES (?, ?)', 3, new Date().toISOString());
  }
}

export async function openOfflineDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      try {
        await migrate(db);
        return db;
      } catch (error) {
        dbPromise = null;
        throw error;
      }
    })();
  }
  return dbPromise;
}

function bindValue(value: unknown): string | number | null {
  if (value == null) return null;
  if (typeof value === 'number') return value;
  return String(value);
}

export async function recoverFromMigrationFailure(): Promise<void> {
  dbPromise = null;
  try {
    const db = await SQLite.openDatabaseAsync(DB_NAME);
    let exportedCore: unknown[] = [];
    let exportedMedia: unknown[] = [];
    try {
      exportedCore = await db.getAllAsync('SELECT * FROM outbox_core');
      exportedMedia = await db.getAllAsync('SELECT * FROM outbox_media');
    } catch {
      exportedCore = [];
      exportedMedia = [];
    }
    await db.execAsync('DROP TABLE IF EXISTS cache_entities;');
    await db.execAsync('DROP TABLE IF EXISTS kv;');
    await db.execAsync('DROP TABLE IF EXISTS breadcrumbs;');
    await migrate(db);
    for (const row of exportedCore as Array<Record<string, unknown>>) {
      await db.runAsync(
        `INSERT OR REPLACE INTO outbox_core
         (id, companyId, userId, kind, path, method, idempotencyKey, clientOpId, entityId, body, state, attempts, nextAttemptAt, lastError, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bindValue(row.id), bindValue(row.companyId), bindValue(row.userId), bindValue(row.kind), bindValue(row.path), bindValue(row.method), bindValue(row.idempotencyKey), bindValue(row.clientOpId), bindValue(row.entityId), bindValue(row.body), bindValue(row.state), bindValue(row.attempts), bindValue(row.nextAttemptAt), bindValue(row.lastError), bindValue(row.createdAt), bindValue(row.updatedAt)
      );
    }
    for (const row of exportedMedia as Array<Record<string, unknown>>) {
      await db.runAsync(
        `INSERT OR REPLACE INTO outbox_media
         (id, companyId, userId, parentOpId, category, localUri, mime, attachmentId, state, attempts, lastError, sensitive, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bindValue(row.id), bindValue(row.companyId), bindValue(row.userId), bindValue(row.parentOpId), bindValue(row.category), bindValue(row.localUri), bindValue(row.mime), bindValue(row.attachmentId), bindValue(row.state), bindValue(row.attempts), bindValue(row.lastError), bindValue(row.sensitive), bindValue(row.createdAt), bindValue(row.updatedAt)
      );
    }
    dbPromise = Promise.resolve(db);
  } catch {
    dbPromise = null;
  }
}

export function rowInScope(row: { userId: string; companyId: string }, scope: Scope | null = currentScope): boolean {
  return pendingBelongsTo(row, scope);
}

export async function clearScopeData(scope: Scope, options: { includeOutbox: boolean }): Promise<void> {
  const db = await openOfflineDb();
  await db.runAsync('DELETE FROM cache_entities WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
  await db.runAsync('DELETE FROM kv WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
  await db.runAsync('DELETE FROM breadcrumbs WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
  if (options.includeOutbox) {
    await db.runAsync('DELETE FROM outbox_core WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
    await db.runAsync('DELETE FROM outbox_media WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
    await db.runAsync('DELETE FROM location_outbox WHERE companyId = ? AND userId = ?', scope.companyId, scope.userId);
  }
}

export async function countPendingOps(scope: Scope | null = currentScope): Promise<number> {
  if (!scope) return 0;
  const db = await openOfflineDb();
  const core = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) as n FROM outbox_core WHERE companyId = ? AND userId = ? AND state != 'confirmed'`,
    scope.companyId,
    scope.userId
  );
  const media = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) as n FROM outbox_media WHERE companyId = ? AND userId = ? AND state != 'confirmed'`,
    scope.companyId,
    scope.userId
  );
  const locations = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) as n FROM location_outbox WHERE companyId = ? AND userId = ? AND state != 'uploaded'`,
    scope.companyId,
    scope.userId
  );
  return (core?.n ?? 0) + (media?.n ?? 0) + (locations?.n ?? 0);
}
