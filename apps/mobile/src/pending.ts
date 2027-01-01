import { api, ApiError, isNetworkError, newKey } from './api';
import { migrateLegacyPending } from './offline/migrate-pending';
import { completeReconcile, honorsIdempotency, pendingBelongsTo } from './offline/logic';
import { enqueueOp, findOp, listOpenOps, updateOp, type OutboxRow } from './offline/outbox';
import { setOfflineScope, offlineScope, type Scope } from './offline/db';
import { writeKv } from './offline/cache';
import { confirmIntakeClaim, prepareIntakeUploads, rememberAssignmentKey, retryAssignIfNeeded, runSync } from './offline/sync';
import { readKv } from './offline/cache';

export type PendingKind = 'complete' | 'intake' | 'assign' | 'verify' | 'advance';

export type PendingScope = Scope;

export type PendingOperation = {
  id: string;
  kind: PendingKind;
  path: string;
  method: string;
  key: string;
  body: unknown;
  serviceId?: string;
  userId: string;
  companyId: string;
  createdAt: string;
  clientOpId?: string;
  state?: string;
};

export { completeReconcile, pendingBelongsTo };

export function setPendingScope(next: PendingScope | null): void {
  setOfflineScope(next);
}

export function pendingScope(): PendingScope | null {
  return offlineScope();
}

function toPending(row: OutboxRow): PendingOperation {
  return {
    id: row.id,
    kind: row.kind as PendingKind,
    path: row.path,
    method: row.method,
    key: row.idempotencyKey ?? row.clientOpId,
    body: row.body,
    serviceId: row.entityId ?? undefined,
    userId: row.userId,
    companyId: row.companyId,
    createdAt: row.createdAt,
    clientOpId: row.clientOpId,
    state: row.state
  };
}

export async function listPending(): Promise<PendingOperation[]> {
  await migrateLegacyPending().catch(() => undefined);
  return (await listOpenOps()).map(toPending);
}

export async function getPending(kind: PendingKind, serviceId?: string): Promise<PendingOperation | null> {
  await migrateLegacyPending().catch(() => undefined);
  const row = await findOp(kind, serviceId);
  return row ? toPending(row) : null;
}

export async function savePending(operation: PendingOperation): Promise<PendingOperation> {
  const existing = await findOp(operation.kind, operation.serviceId);
  if (existing) {
    await updateOp(existing.id, { body: operation.body, idempotencyKey: operation.key });
    return { ...operation, id: existing.id, clientOpId: existing.clientOpId };
  }
  const saved = await enqueueOp({
    kind: operation.kind,
    path: operation.path,
    method: operation.method,
    entityId: operation.serviceId ?? null,
    body: operation.body,
    idempotencyKey: operation.key,
    clientOpId: operation.clientOpId ?? operation.key
  });
  return toPending(saved);
}

export async function clearPending(id: string): Promise<void> {
  await updateOp(id, { state: 'confirmed' });
}

export async function clearPendingFor(kind: PendingKind, serviceId?: string): Promise<void> {
  const row = await findOp(kind, serviceId);
  if (row) await updateOp(row.id, { state: 'confirmed' });
}

export async function clearAllPending(): Promise<void> {
  const rows = await listOpenOps();
  for (const row of rows) await updateOp(row.id, { state: 'confirmed' });
}

export function beginOperation(input: Omit<PendingOperation, 'id' | 'key' | 'createdAt' | 'userId' | 'companyId'> & { key?: string }): PendingOperation {
  const scope = pendingScope();
  if (!scope) throw new Error('A signed-in company session is required before starting a pending operation.');
  const key = input.key ?? newKey();
  return {
    ...input,
    id: `${input.kind}:${input.serviceId ?? 'new'}:${Date.now()}`,
    key,
    clientOpId: key,
    userId: scope.userId,
    companyId: scope.companyId,
    createdAt: new Date().toISOString()
  };
}

export async function sendPending<T>(operation: PendingOperation): Promise<T> {
  if (!pendingBelongsTo(operation, pendingScope())) {
    throw new Error('This pending operation belongs to another company or user.');
  }
  const saved = await savePending(operation);
  await updateOp(saved.id, { state: 'submitted' });
  try {
    let body = saved.body;
    let assignmentIdempotencyKey: string | undefined;
    if (saved.kind === 'intake') {
      const current = await prepareIntakeUploads({
        id: saved.id,
        idempotencyKey: saved.key,
        body: saved.body
      });
      body = current;
      if (current.intent === 'assign') {
        assignmentIdempotencyKey = (await readKv<string>(`intake-assignment:${saved.key}`)) ?? undefined;
        if (!assignmentIdempotencyKey) {
          assignmentIdempotencyKey = newKey();
          await rememberAssignmentKey(saved.key, assignmentIdempotencyKey);
        }
      }
    }
    const result = await api<T>(saved.path, {
      method: saved.method,
      body,
      idempotencyKey: honorsIdempotency(saved.path) ? saved.key : undefined,
      assignmentIdempotencyKey
    });
    if (saved.kind === 'intake' && result.data && typeof result.data === 'object' && 'serviceId' in (result.data as object)) {
      const intake = result.data as { serviceId?: string; assignmentResult?: string; version?: number; driverId?: string };
      if (intake.serviceId) {
        await confirmIntakeClaim({ id: saved.id, idempotencyKey: saved.key }, intake.serviceId);
        const driverId = (body as { driverId?: string }).driverId;
        if ((body as { intent?: string }).intent === 'assign' && intake.assignmentResult !== 'offer_sent' && assignmentIdempotencyKey) {
          await retryAssignIfNeeded(intake.serviceId, driverId, intake.version, assignmentIdempotencyKey);
        }
      }
    }
    await updateOp(saved.id, { state: 'confirmed', lastError: null });
    if (saved.kind === 'complete' && saved.serviceId && result.data && typeof result.data === 'object' && 'links' in (result.data as object)) {
      await writeKv(`complete-links:${saved.serviceId}`, (result.data as { links?: unknown }).links ?? []);
    }
    return result.data;
  } catch (error) {
    if (isNetworkError(error) || (error instanceof ApiError && error.status >= 500)) {
      await updateOp(saved.id, { state: 'waiting', lastError: error instanceof Error ? error.message : 'Waiting to sync' });
      throw error;
    }
    if (error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED') {
      await updateOp(saved.id, { state: 'waiting', lastError: error.message });
      throw error;
    }
    if (error instanceof ApiError && (error.code === 'STALE_VERSION' || error.code === 'OVERPAYMENT' || error.code === 'POSSIBLE_DUPLICATE_PAYMENT' || error.code === 'VALIDATION' || error.code === 'INVALID_TRANSITION')) {
      await updateOp(saved.id, { state: 'rejected', lastError: error.message });
    }
    throw error;
  }
}

export async function reconcileComplete(serviceId: string): Promise<{
  outcome: 'none' | 'committed' | 'retry' | 'unknown' | 'reconcile';
  operation: PendingOperation | null;
  status: string | null;
}> {
  const operation = await getPending('complete', serviceId);
  if (!operation) return { outcome: 'none', operation: null, status: null };
  try {
    const replay = await sendPending<{ service?: { status?: string }; links?: unknown[] }>(operation).catch(() => null);
    if (replay && Array.isArray(replay.links)) {
      return { outcome: 'committed', operation: null, status: replay.service?.status ?? null };
    }
    const detail = await api<{ status: string; events?: { clientEventId?: string | null }[] }>(`/driver/services/${serviceId}`);
    const matched = (detail.data.events ?? []).some(event => event.clientEventId && event.clientEventId === operation.clientOpId);
    if (matched) {
      await clearPending(operation.id);
      return { outcome: 'committed', operation: null, status: detail.data.status };
    }
    return { outcome: completeReconcile(detail.data.status), operation, status: detail.data.status };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { outcome: 'unknown', operation, status: null };
    }
    throw error;
  }
}

export async function reconcilePendingCompletes(): Promise<void> {
  await runSync().catch(() => undefined);
}

export function reuseKey(existing: { key?: string } | null | undefined, mint: () => string): string {
  return existing?.key ?? mint();
}
