import { newKey } from '../api';
import { offlineScope, openOfflineDb } from './db';

const MAX_BREADCRUMBS = 400;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function recordBreadcrumb(point: { lat: number; lng: number; accuracy?: number | null }): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  await db.runAsync(
    `INSERT INTO breadcrumbs (id, companyId, userId, lat, lng, accuracy, recordedAt, sealed)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    newKey(),
    scope.companyId,
    scope.userId,
    point.lat,
    point.lng,
    point.accuracy ?? null,
    new Date().toISOString()
  );
  await pruneBreadcrumbs();
}

export async function pruneBreadcrumbs(): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  const cutoff = new Date(Date.now() - MAX_AGE_MS).toISOString();
  await db.runAsync(
    'DELETE FROM breadcrumbs WHERE companyId = ? AND userId = ? AND recordedAt < ?',
    scope.companyId,
    scope.userId,
    cutoff
  );
  const extras = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM breadcrumbs WHERE companyId = ? AND userId = ? ORDER BY recordedAt DESC LIMIT -1 OFFSET ?`,
    scope.companyId,
    scope.userId,
    MAX_BREADCRUMBS
  );
  for (const row of extras) {
    await db.runAsync('DELETE FROM breadcrumbs WHERE id = ?', row.id);
  }
}

export async function readBreadcrumbCount(): Promise<number> {
  const scope = offlineScope();
  if (!scope) return 0;
  const db = await openOfflineDb();
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) as n FROM breadcrumbs WHERE companyId = ? AND userId = ?',
    scope.companyId,
    scope.userId
  );
  return row?.n ?? 0;
}
