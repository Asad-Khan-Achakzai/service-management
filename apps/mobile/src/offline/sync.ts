import { api, ApiError, isAuthError, isNetworkError } from '../api';
import { evictCache, readKv, writeCache, writeKv } from './cache';
import { deleteMediaFile } from './files';
import {
  confirmAdvanceFromEvents,
  confirmCompleteFromReplay,
  honorsIdempotency,
  idempotencyLikelyExpired,
  nextBackoffMs,
  postExpiryCompleteOutcome,
  sortFifo,
  threadVersion,
  type ServiceEventRow
} from './logic';
import { enqueueMedia, listMedia, listOpenOps, mediaForParent, updateMedia, updateOp, type OutboxRow } from './outbox';
import { readFileBase64 } from './files';
import { discardIntakeFile, isIntakeUploadCancelled, uploadIntakeFile } from '../upload';

export type SyncSummary = {
  confirmed: number;
  waiting: number;
  rejected: number;
  conflicts: number;
};

let running = false;
let pausedForAuth = false;

export function syncPausedForAuth(): boolean {
  return pausedForAuth;
}

export function resumeSyncAfterAuth(): void {
  pausedForAuth = false;
}

function permanentUploadFailure(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 408 && error.status !== 429;
}

async function sendMedia(parentKey?: string | null): Promise<void> {
  const rows = (await listMedia()).filter(row => row.state !== 'confirmed' && row.state !== 'rejected' && !row.attachmentId && (!parentKey || row.parentOpId === parentKey));
  for (const row of rows) {
    const uploadId = row.clientUploadId || row.id;
    if (row.category === 'service_intake' && isIntakeUploadCancelled(uploadId)) continue;
    await updateMedia(row.id, { state: 'submitted', attempts: row.attempts + 1, lastError: null });
    try {
      if (row.category === 'service_intake') {
        if (row.kind === 'audio' && row.recordingState && row.recordingState !== 'finalized') {
          await updateMedia(row.id, { state: 'waiting', lastError: 'Voice note is not finalized' });
          continue;
        }
        const uploaded = await uploadIntakeFile({
          uri: row.localUri,
          clientUploadId: uploadId,
          kind: row.kind || 'image',
          originalName: row.originalName || 'upload',
          durationMs: row.durationMs,
          onProgress: percent => {
            updateMedia(row.id, { progress: percent }).catch(() => undefined);
          }
        });
        const stillQueued = (await listMedia()).some(item => item.id === row.id);
        if (!stillQueued || isIntakeUploadCancelled(uploadId)) {
          await discardIntakeFile(uploaded.id).catch(() => undefined);
          continue;
        }
        await updateMedia(row.id, { attachmentId: uploaded.id, state: 'confirmed', lastError: null, progress: 100 });
        continue;
      }
      const dataBase64 = await readFileBase64(row.localUri);
      const uploaded = await api<{ id: string }>('/files', {
        method: 'POST',
        body: { mime: row.mime, dataBase64, category: row.category }
      });
      await updateMedia(row.id, { attachmentId: uploaded.data.id, state: 'confirmed', lastError: null });
    } catch (error) {
      if (row.category === 'service_intake' && isIntakeUploadCancelled(uploadId)) continue;
      const stillQueued = (await listMedia()).some(item => item.id === row.id);
      if (!stillQueued) continue;
      const message = error instanceof Error ? error.message : 'Upload failed';
      await updateMedia(row.id, { state: permanentUploadFailure(error) ? 'rejected' : 'waiting', lastError: message });
      if (isAuthError(error)) {
        pausedForAuth = true;
        return;
      }
    }
  }
}

export async function uploadIntakeAttachments(parentKey: string): Promise<void> {
  await sendMedia(parentKey);
}

async function refetchDriverJob(serviceId: string): Promise<{ status?: string; version?: number; events?: ServiceEventRow[] } | null> {
  try {
    const detail = await api<{ status?: string; version?: number; events?: ServiceEventRow[] }>(`/driver/services/${serviceId}`);
    await writeCache('driverJob', serviceId, detail.data);
    return detail.data;
  } catch {
    return null;
  }
}

async function applyAdvance(row: OutboxRow): Promise<'confirmed' | 'waiting' | 'rejected' | 'conflict'> {
  const body = { ...(row.body as Record<string, unknown>) };
  await updateOp(row.id, { state: 'submitted', attempts: row.attempts + 1 });
  try {
    const result = await api<{ version?: number; status?: string }>(row.path, { method: row.method, body });
    if (row.entityId && typeof result.data.version === 'number') {
      await threadFollowing(row.entityId, result.data.version);
      await writeCache('driverJob', row.entityId, result.data);
    }
    await updateOp(row.id, { state: 'confirmed', lastError: null });
    return 'confirmed';
  } catch (error) {
    if (isAuthError(error)) {
      pausedForAuth = true;
      await updateOp(row.id, { state: 'waiting', lastError: 'Session expired during sync' });
      return 'waiting';
    }
    if (isNetworkError(error) || (error instanceof ApiError && error.status >= 500)) {
      await updateOp(row.id, {
        state: 'waiting',
        lastError: error instanceof Error ? error.message : 'Network unavailable',
        nextAttemptAt: new Date(Date.now() + nextBackoffMs(row.attempts + 1)).toISOString()
      });
      return 'waiting';
    }
    if (error instanceof ApiError && (error.code === 'STALE_VERSION' || error.code === 'INVALID_TRANSITION' || error.code === 'CONFLICT')) {
      const detail = row.entityId ? await refetchDriverJob(row.entityId) : null;
      const target = String((row.body as { to?: string }).to ?? '');
      const outcome = confirmAdvanceFromEvents(detail?.events, row.clientOpId, target);
      if (outcome === 'confirmed') {
        await updateOp(row.id, { state: 'confirmed', lastError: null });
        return 'confirmed';
      }
      await updateOp(row.id, {
        state: 'rejected',
        lastError: 'The server state changed and this offline step cannot be proven. Reconcile before retrying.'
      });
      return 'conflict';
    }
    await updateOp(row.id, { state: 'rejected', lastError: error instanceof Error ? error.message : 'Rejected' });
    return 'rejected';
  }
}

async function threadFollowing(entityId: string, version: number): Promise<void> {
  const following = (await listOpenOps()).filter(row => row.entityId === entityId && row.state !== 'rejected');
  for (const row of following) {
    if (row.body && typeof row.body === 'object') {
      await updateOp(row.id, { body: threadVersion(row.body as Record<string, unknown>, version) });
    }
  }
}

async function applyComplete(row: OutboxRow): Promise<'confirmed' | 'waiting' | 'rejected' | 'conflict'> {
  const media = await mediaForParent(row.id);
  if (media.some(item => !item.attachmentId)) {
    await updateOp(row.id, { state: 'waiting', lastError: 'Waiting for photos to upload' });
    return 'waiting';
  }
  const photoAttachmentIds = media.map(item => item.attachmentId).filter((id): id is string => Boolean(id));
  const body = {
    ...(row.body as Record<string, unknown>),
    ...(photoAttachmentIds.length ? { photoAttachmentIds } : {})
  };
  await updateOp(row.id, { state: 'submitted', attempts: row.attempts + 1, body });
  try {
    const result = await api<{ service?: { status?: string; version?: number }; links?: { id?: string }[] }>(row.path, {
      method: row.method,
      body,
      idempotencyKey: row.idempotencyKey ?? undefined
    });
    if (!confirmCompleteFromReplay(result.data)) {
      await updateOp(row.id, { state: 'rejected', lastError: 'Completion response did not include financial links.' });
      return 'rejected';
    }
    if (row.entityId) {
      await writeCache('driverJob', row.entityId, result.data.service ?? result.data);
      await writeKv(`complete-links:${row.entityId}`, result.data.links ?? []);
      await evictCache('driverJobs', '_list');
    }
    await updateOp(row.id, { state: 'confirmed', lastError: null });
    return 'confirmed';
  } catch (error) {
    if (isAuthError(error)) {
      pausedForAuth = true;
      await updateOp(row.id, { state: 'waiting', lastError: 'Session expired during sync' });
      return 'waiting';
    }
    if (isNetworkError(error) || (error instanceof ApiError && error.status >= 500)) {
      await updateOp(row.id, {
        state: 'waiting',
        lastError: error instanceof Error ? error.message : 'Network unavailable',
        nextAttemptAt: new Date(Date.now() + nextBackoffMs(row.attempts + 1)).toISOString()
      });
      return 'waiting';
    }
    if (error instanceof ApiError && error.code === 'INVALID_TRANSITION' && idempotencyLikelyExpired(row.createdAt)) {
      const detail = row.entityId ? await refetchDriverJob(row.entityId) : null;
      const outcome = postExpiryCompleteOutcome({
        errorCode: error.code,
        serviceStatus: detail?.status,
        events: detail?.events,
        clientOpId: row.clientOpId
      });
      if (outcome === 'confirmed') {
        await updateOp(row.id, { state: 'confirmed', lastError: null });
        return 'confirmed';
      }
      await updateOp(row.id, {
        state: 'rejected',
        lastError: 'Completion may already be on the server, but payment and tip ids cannot be recovered. Reconcile the collected cash before retrying.'
      });
      return 'conflict';
    }
    if (error instanceof ApiError && error.message.includes('photo')) {
      await updateOp(row.id, { state: 'waiting', lastError: error.message });
      for (const item of media) {
        if (item.attachmentId) await updateMedia(item.id, { attachmentId: null, state: 'waiting', lastError: 'Attachment missing on server; re-upload required' });
      }
      return 'waiting';
    }
    await updateOp(row.id, { state: 'rejected', lastError: error instanceof Error ? error.message : 'Completion rejected' });
    return 'rejected';
  }
}

async function applyIdempotent(row: OutboxRow): Promise<'confirmed' | 'waiting' | 'rejected'> {
  await updateOp(row.id, { state: 'submitted', attempts: row.attempts + 1 });
  try {
    let body = row.body;
    if (row.kind === 'intake') {
      body = await prepareIntakeUploads(row);
    }
    const assignmentKey = row.kind === 'intake' ? await readAssignmentKey(row.idempotencyKey) : null;
    const result = await api<{ serviceId?: string; assignmentResult?: string; version?: number; status?: string }>(row.path, {
      method: row.method,
      body,
      idempotencyKey: honorsIdempotency(row.path) ? (row.idempotencyKey ?? undefined) : undefined,
      assignmentIdempotencyKey: assignmentKey ?? undefined
    });
    if (row.kind === 'intake' && result.data.serviceId) {
      await confirmIntakeClaim(row, result.data.serviceId);
      if ((row.body as { intent?: string }).intent === 'assign' && result.data.assignmentResult !== 'offer_sent' && assignmentKey) {
        await retryAssignIfNeeded(result.data.serviceId, (row.body as { driverId?: string }).driverId, result.data.version, assignmentKey);
      }
    }
    await updateOp(row.id, { state: 'confirmed', lastError: null });
    return 'confirmed';
  } catch (error) {
    if (isAuthError(error)) {
      pausedForAuth = true;
      await updateOp(row.id, { state: 'waiting', lastError: 'Session expired during sync' });
      return 'waiting';
    }
    if (isNetworkError(error) || (error instanceof ApiError && error.status >= 500) || (error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED')) {
      await updateOp(row.id, {
        state: 'waiting',
        lastError: error instanceof Error ? error.message : 'Retry later',
        nextAttemptAt: new Date(Date.now() + nextBackoffMs(row.attempts + 1)).toISOString()
      });
      return 'waiting';
    }
    await updateOp(row.id, { state: 'rejected', lastError: error instanceof Error ? error.message : 'Rejected' });
    return 'rejected';
  }
}

export async function runSync(): Promise<SyncSummary> {
  const summary: SyncSummary = { confirmed: 0, waiting: 0, rejected: 0, conflicts: 0 };
  if (running || pausedForAuth) return summary;
  running = true;
  try {
    const stale = await listOpenOps();
    for (const row of stale.filter(item => item.state === 'submitted')) {
      await updateOp(row.id, { state: 'waiting', lastError: 'Recovered after an interrupted sync' });
    }
    await sendMedia();
    const { flushLocationOutbox } = await import('../tracking/sync');
    await flushLocationOutbox().catch(() => undefined);
    const due = sortFifo((await listOpenOps()).filter(row => row.state === 'saved' || row.state === 'waiting'));
    const blocked = new Set<string>();
    for (const row of due) {
      if (row.entityId && blocked.has(row.entityId)) continue;
      if (row.nextAttemptAt && new Date(row.nextAttemptAt).getTime() > Date.now() && row.state === 'waiting') continue;
      let outcome: 'confirmed' | 'waiting' | 'rejected' | 'conflict' = 'waiting';
      if (row.kind === 'advance') outcome = await applyAdvance(row);
      else if (row.kind === 'complete') outcome = await applyComplete(row);
      else if (row.kind === 'heartbeat') {
        try {
          await api(row.path, { method: row.method, body: row.body });
          await updateOp(row.id, { state: 'confirmed' });
          outcome = 'confirmed';
        } catch {
          await updateOp(row.id, { state: 'confirmed' });
          outcome = 'confirmed';
        }
      } else outcome = await applyIdempotent(row);
      if (outcome === 'confirmed') summary.confirmed += 1;
      if (outcome === 'waiting') {
        summary.waiting += 1;
        if (row.entityId) blocked.add(row.entityId);
      }
      if (outcome === 'rejected') {
        summary.rejected += 1;
        if (row.entityId) blocked.add(row.entityId);
      }
      if (outcome === 'conflict') {
        summary.conflicts += 1;
        if (row.entityId) blocked.add(row.entityId);
      }
      if (pausedForAuth) break;
    }
  } finally {
    running = false;
  }
  return summary;
}

export async function queueCapturedMedia(parentOpId: string | null, category: string, localUri: string): Promise<string> {
  const row = await enqueueMedia({ parentOpId, category, localUri });
  return row.id;
}

export async function rememberAssignmentKey(intakeKey: string, assignmentKey: string): Promise<void> {
  await writeKv(`intake-assignment:${intakeKey}`, assignmentKey);
}

async function readAssignmentKey(intakeKey: string | null): Promise<string | null> {
  if (!intakeKey) return null;
  return readKv<string>(`intake-assignment:${intakeKey}`);
}

export async function prepareIntakeUploads(row: { id: string; idempotencyKey?: string | null; body: unknown }): Promise<Record<string, unknown>> {
  await sendMedia(row.idempotencyKey);
  const media = (await listMedia()).filter(item => item.category === 'service_intake' && (item.parentOpId === row.id || item.parentOpId === row.idempotencyKey));
  if (media.some(item => item.kind === 'audio' && item.recordingState && item.recordingState !== 'finalized')) {
    throw new Error('A voice note is not ready to upload.');
  }
  if (media.some(item => item.state === 'rejected')) {
    throw new Error(media.find(item => item.state === 'rejected')?.lastError || 'An intake attachment was rejected.');
  }
  if (media.some(item => !item.attachmentId)) {
    throw new Error('Waiting for intake attachments to upload');
  }
  const ids = media.map(item => item.attachmentId).filter((id): id is string => Boolean(id));
  const body = { ...(row.body as Record<string, unknown>) };
  delete body.intakeClientUploadIds;
  if (!Array.isArray(body.intakeAttachmentIds) || body.intakeAttachmentIds.length === 0) {
    body.intakeAttachmentIds = ids;
  }
  await updateOp(row.id, { body });
  return body;
}

export async function confirmIntakeClaim(row: { id: string; idempotencyKey?: string | null }, serviceId: string): Promise<void> {
  const detail = await api<{ intakeAttachmentIds?: string[] }>(`/services/${serviceId}`);
  const claimed = new Set(detail.data.intakeAttachmentIds ?? []);
  const media = (await listMedia()).filter(item => item.category === 'service_intake' && (item.parentOpId === row.id || item.parentOpId === row.idempotencyKey));
  for (const item of media) {
    if (item.attachmentId && claimed.has(item.attachmentId)) {
      await updateMedia(item.id, { serviceId, state: 'confirmed' });
      await deleteMediaFile(item.localUri).catch(() => undefined);
    }
  }
}

export async function retryAssignIfNeeded(serviceId: string, driverId: string | undefined, version: number | undefined, assignmentKey: string): Promise<void> {
  if (!driverId || version == null) return;
  const detail = await api<{ status?: string; version?: number; currentAssignmentId?: string | null }>(`/services/${serviceId}`);
  if (detail.data.currentAssignmentId || detail.data.status !== 'pending_assignment') return;
  await api(`/services/${serviceId}/assign`, {
    method: 'POST',
    body: { driverId, version: detail.data.version ?? version },
    idempotencyKey: assignmentKey
  });
}
