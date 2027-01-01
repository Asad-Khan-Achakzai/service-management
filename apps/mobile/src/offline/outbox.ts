import { newKey } from '../api';
import { canQueueOffline, honorsIdempotency, isOnlineOnlyKind, type OpState, type OutboxKind } from './logic';
import { offlineScope, openOfflineDb, type Scope } from './db';
import { openSensitive, sealSensitive } from './crypto';

export type OutboxRow = {
  id: string;
  companyId: string;
  userId: string;
  kind: OutboxKind | string;
  path: string;
  method: string;
  idempotencyKey: string | null;
  clientOpId: string;
  entityId: string | null;
  body: unknown;
  state: OpState;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MediaRow = {
  id: string;
  companyId: string;
  userId: string;
  parentOpId: string | null;
  category: string;
  localUri: string;
  mime: string;
  attachmentId: string | null;
  state: OpState;
  attempts: number;
  lastError: string | null;
  sensitive: boolean;
  clientUploadId?: string | null;
  kind?: string | null;
  originalName?: string | null;
  byteSize?: number | null;
  durationMs?: number | null;
  recordingState?: string | null;
  serviceId?: string | null;
  progress?: number | null;
  createdAt: string;
  updatedAt: string;
};

type CoreRecord = {
  id: string;
  companyId: string;
  userId: string;
  kind: string;
  path: string;
  method: string;
  idempotencyKey: string | null;
  clientOpId: string;
  entityId: string | null;
  body: string;
  state: OpState;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

async function decodeBody(raw: string): Promise<unknown> {
  const opened = raw.startsWith('v1:') ? await openSensitive(raw) : raw;
  if (opened == null) throw new Error('A queued operation could not be decrypted. Sign in again after restoring device credentials.');
  return JSON.parse(opened);
}

async function encodeBody(body: unknown): Promise<string> {
  return sealSensitive(JSON.stringify(body ?? null));
}

async function mapCore(row: CoreRecord): Promise<OutboxRow> {
  return { ...row, body: await decodeBody(row.body) };
}

export async function enqueueOp(input: {
  kind: OutboxKind | string;
  path: string;
  method?: string;
  entityId?: string | null;
  body: unknown;
  idempotencyKey?: string | null;
  clientOpId?: string;
}): Promise<OutboxRow> {
  if (isOnlineOnlyKind(input.kind)) {
    throw new Error('This action stays online until the server can safely reconcile an offline copy.');
  }
  const scope = offlineScope();
  if (!scope) throw new Error('A signed-in company session is required before saving a pending operation.');
  const now = new Date().toISOString();
  const clientOpId = input.clientOpId ?? newKey();
  const row: OutboxRow = {
    id: `${input.kind}:${input.entityId ?? 'new'}:${clientOpId}`,
    companyId: scope.companyId,
    userId: scope.userId,
    kind: input.kind,
    path: input.path,
    method: input.method ?? 'POST',
    idempotencyKey: honorsIdempotency(input.path) ? (input.idempotencyKey ?? newKey()) : null,
    clientOpId,
    entityId: input.entityId ?? null,
    body: input.body,
    state: 'saved',
    attempts: 0,
    nextAttemptAt: now,
    lastError: null,
    createdAt: now,
    updatedAt: now
  };
  const db = await openOfflineDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO outbox_core
     (id, companyId, userId, kind, path, method, idempotencyKey, clientOpId, entityId, body, state, attempts, nextAttemptAt, lastError, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.companyId,
    row.userId,
    row.kind,
    row.path,
    row.method,
    row.idempotencyKey,
    row.clientOpId,
    row.entityId,
    await encodeBody(row.body),
    row.state,
    row.attempts,
    row.nextAttemptAt,
    row.lastError,
    row.createdAt,
    row.updatedAt
  );
  return row;
}

export async function listOps(scope: Scope | null = offlineScope()): Promise<OutboxRow[]> {
  if (!scope) return [];
  const db = await openOfflineDb();
  const rows = await db.getAllAsync<CoreRecord>(
    `SELECT * FROM outbox_core WHERE companyId = ? AND userId = ? ORDER BY createdAt ASC`,
    scope.companyId,
    scope.userId
  );
  return Promise.all(rows.map(mapCore));
}

export async function listOpenOps(scope: Scope | null = offlineScope()): Promise<OutboxRow[]> {
  return (await listOps(scope)).filter(row => row.state !== 'confirmed');
}

export async function getOp(id: string): Promise<OutboxRow | null> {
  const db = await openOfflineDb();
  const row = await db.getFirstAsync<CoreRecord>('SELECT * FROM outbox_core WHERE id = ?', id);
  if (!row) return null;
  const scope = offlineScope();
  if (scope && (row.companyId !== scope.companyId || row.userId !== scope.userId)) return null;
  return mapCore(row);
}

export async function findOp(kind: string, entityId?: string): Promise<OutboxRow | null> {
  const rows = await listOpenOps();
  return rows.find(row => row.kind === kind && (entityId ? row.entityId === entityId : true)) ?? null;
}

export async function updateOp(id: string, patch: Partial<Pick<OutboxRow, 'state' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'body' | 'idempotencyKey'>>): Promise<void> {
  const current = await getOp(id);
  if (!current) return;
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  const db = await openOfflineDb();
  await db.runAsync(
    `UPDATE outbox_core SET body = ?, state = ?, attempts = ?, nextAttemptAt = ?, lastError = ?, idempotencyKey = ?, updatedAt = ? WHERE id = ?`,
    await encodeBody(next.body),
    next.state,
    next.attempts,
    next.nextAttemptAt,
    next.lastError,
    next.idempotencyKey,
    next.updatedAt,
    id
  );
}

export async function enqueueMedia(input: {
  parentOpId?: string | null;
  category: string;
  localUri: string;
  mime?: string;
  clientUploadId?: string | null;
  kind?: string | null;
  originalName?: string | null;
  byteSize?: number | null;
  durationMs?: number | null;
  recordingState?: string | null;
}): Promise<MediaRow> {
  const scope = offlineScope();
  if (!scope) throw new Error('A signed-in company session is required before saving media.');
  const now = new Date().toISOString();
  const row: MediaRow = {
    id: `media:${newKey()}`,
    companyId: scope.companyId,
    userId: scope.userId,
    parentOpId: input.parentOpId ?? null,
    category: input.category,
    localUri: input.localUri,
    mime: input.mime ?? 'image/jpeg',
    attachmentId: null,
    state: 'saved',
    attempts: 0,
    lastError: null,
    sensitive: input.category === 'selfie',
    clientUploadId: input.clientUploadId ?? null,
    kind: input.kind ?? null,
    originalName: input.originalName ?? null,
    byteSize: input.byteSize ?? null,
    durationMs: input.durationMs ?? null,
    recordingState: input.recordingState ?? null,
    serviceId: null,
    progress: 0,
    createdAt: now,
    updatedAt: now
  };
  const db = await openOfflineDb();
  await db.runAsync(
    `INSERT INTO outbox_media
     (id, companyId, userId, parentOpId, category, localUri, mime, attachmentId, state, attempts, lastError, sensitive, clientUploadId, kind, originalName, byteSize, durationMs, recordingState, serviceId, progress, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id, row.companyId, row.userId, row.parentOpId, row.category, row.localUri, row.mime, row.attachmentId,
    row.state, row.attempts, row.lastError, row.sensitive ? 1 : 0, row.clientUploadId ?? null, row.kind ?? null,
    row.originalName ?? null, row.byteSize ?? null, row.durationMs ?? null, row.recordingState ?? null, row.serviceId ?? null,
    row.progress ?? 0, row.createdAt, row.updatedAt
  );
  return row;
}

export async function listMedia(scope: Scope | null = offlineScope()): Promise<MediaRow[]> {
  if (!scope) return [];
  const db = await openOfflineDb();
  const rows = await db.getAllAsync<Omit<MediaRow, 'sensitive'> & { sensitive: number }>(
    `SELECT * FROM outbox_media WHERE companyId = ? AND userId = ? ORDER BY createdAt ASC`,
    scope.companyId,
    scope.userId
  );
  return rows.map(row => ({ ...row, sensitive: Boolean(row.sensitive) }));
}

export async function updateMedia(id: string, patch: Partial<Pick<MediaRow, 'attachmentId' | 'state' | 'attempts' | 'lastError' | 'progress' | 'serviceId' | 'recordingState' | 'localUri' | 'byteSize'>>): Promise<void> {
  const db = await openOfflineDb();
  const current = (await listMedia()).find(row => row.id === id);
  if (!current) return;
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  await db.runAsync(
    `UPDATE outbox_media SET attachmentId = ?, state = ?, attempts = ?, lastError = ?, progress = ?, serviceId = ?, recordingState = ?, localUri = ?, byteSize = ?, updatedAt = ? WHERE id = ?`,
    next.attachmentId, next.state, next.attempts, next.lastError, next.progress ?? 0, next.serviceId ?? null, next.recordingState ?? null, next.localUri, next.byteSize ?? null, next.updatedAt, id
  );
}

export async function deleteMediaRow(id: string): Promise<void> {
  const db = await openOfflineDb();
  await db.runAsync('DELETE FROM outbox_media WHERE id = ?', id);
}

export async function mediaForParent(parentOpId: string): Promise<MediaRow[]> {
  return (await listMedia()).filter(row => row.parentOpId === parentOpId);
}

export function assertQueueable(kind: string): void {
  if (isOnlineOnlyKind(kind) || (!canQueueOffline(kind as OutboxKind) && kind !== 'intake' && kind !== 'assign' && kind !== 'verify')) {
    throw new Error('This action stays online.');
  }
}
