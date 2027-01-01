import { newKey } from '../api';
import { offlineScope, openOfflineDb, type Scope } from '../offline/db';
import { nextLocationBatch, pointBelongsTo, sortLocationQueue, type LocationQueueRow } from './queue-logic';

export type LocationPointInput = {
  lat: number;
  lng: number;
  accuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  recordedAt?: string;
  trackingSessionId?: string | null;
  source?: string;
  deviceHealth?: string | null;
};

async function nextSequence(scope: Scope): Promise<number> {
  const db = await openOfflineDb();
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT MAX(sequence) as n FROM location_outbox WHERE companyId = ? AND userId = ?',
    scope.companyId,
    scope.userId
  );
  return (row?.n ?? 0) + 1;
}

export async function enqueueLocationPoint(input: LocationPointInput): Promise<LocationQueueRow | null> {
  const scope = offlineScope();
  if (!scope) return null;
  const db = await openOfflineDb();
  const now = new Date().toISOString();
  const row: LocationQueueRow = {
    clientPointId: newKey(),
    companyId: scope.companyId,
    userId: scope.userId,
    trackingSessionId: input.trackingSessionId ?? null,
    lat: input.lat,
    lng: input.lng,
    accuracy: input.accuracy ?? null,
    heading: input.heading ?? null,
    speed: input.speed ?? null,
    recordedAt: input.recordedAt ?? now,
    sequence: await nextSequence(scope),
    source: input.source ?? 'gps',
    deviceHealth: input.deviceHealth ?? null,
    state: 'pending'
  };
  await db.runAsync(
    `INSERT INTO location_outbox
     (clientPointId, companyId, userId, trackingSessionId, lat, lng, accuracy, heading, speed, recordedAt, sequence, source, deviceHealth, state, attempts, lastError, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
    row.clientPointId,
    row.companyId,
    row.userId,
    row.trackingSessionId ?? null,
    row.lat,
    row.lng,
    row.accuracy ?? null,
    row.heading ?? null,
    row.speed ?? null,
    row.recordedAt,
    row.sequence,
    row.source,
    row.deviceHealth ?? null,
    row.state,
    now,
    now
  );
  return row;
}

export async function listPendingLocationPoints(scope: Scope | null = offlineScope()): Promise<LocationQueueRow[]> {
  if (!scope) return [];
  const db = await openOfflineDb();
  const rows = await db.getAllAsync<LocationQueueRow>(
    `SELECT clientPointId, companyId, userId, trackingSessionId, lat, lng, accuracy, heading, speed, recordedAt, sequence, source, deviceHealth, state
     FROM location_outbox WHERE companyId = ? AND userId = ? AND state != 'uploaded'`,
    scope.companyId,
    scope.userId
  );
  return sortLocationQueue(rows.filter(row => pointBelongsTo(row, scope)));
}

export async function pendingLocationBatch(limit = 50): Promise<LocationQueueRow[]> {
  return nextLocationBatch(await listPendingLocationPoints(), limit);
}

export async function markLocationResults(results: { clientPointId: string; accepted?: boolean; duplicate?: boolean; reason?: string }[]): Promise<void> {
  const scope = offlineScope();
  if (!scope) return;
  const db = await openOfflineDb();
  const now = new Date().toISOString();
  for (const result of results) {
    if (result.accepted || result.duplicate) {
      await db.runAsync(
        `UPDATE location_outbox SET state = 'uploaded', lastError = NULL, updatedAt = ? WHERE clientPointId = ? AND companyId = ? AND userId = ?`,
        now,
        result.clientPointId,
        scope.companyId,
        scope.userId
      );
    } else {
      await db.runAsync(
        `UPDATE location_outbox SET state = 'pending', attempts = attempts + 1, lastError = ?, updatedAt = ? WHERE clientPointId = ? AND companyId = ? AND userId = ?`,
        result.reason ?? 'rejected',
        now,
        result.clientPointId,
        scope.companyId,
        scope.userId
      );
    }
  }
}

export async function pendingLocationCount(): Promise<number> {
  return (await listPendingLocationPoints()).length;
}
