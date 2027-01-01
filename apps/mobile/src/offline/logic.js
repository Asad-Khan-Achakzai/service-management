export function pendingBodiesMatch(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function honorsIdempotency(path) {
  if (path === '/services/intake' || String(path).endsWith('/intake')) return true;
  if (String(path).includes('/assign')) return true;
  if (String(path).includes('/verify') && !String(path).includes('/driver/')) return true;
  if (String(path).includes('/payments')) return true;
  if (String(path).includes('/complete')) return true;
  if (String(path).includes('/driver/check-in') || String(path).includes('/driver/check-out')) return true;
  if (String(path).includes('/approvals/') && String(path).endsWith('/decide')) return true;
  return false;
}

export function isOnlineOnlyKind(kind) {
  return ['check-in', 'check-out', 'offer', 'expense', 'settlement', 'leave', 'payment', 'refund', 'attendance'].includes(kind);
}

export function canQueueOffline(kind) {
  return kind === 'advance' || kind === 'complete' || kind === 'heartbeat';
}

export function nextBackoffMs(attempts, capMs = 5 * 60 * 1000) {
  const base = 1000 * 2 ** Math.max(0, attempts);
  return Math.min(capMs, base);
}

export function completeReconcile(status) {
  if (status === 'pending_review' || status === 'completed') return 'reconcile';
  if (status === 'in_progress') return 'retry';
  return 'unknown';
}

export function pendingBelongsTo(row, current) {
  return Boolean(current && row?.userId === current.userId && row?.companyId === current.companyId);
}

export function reuseKey(existing, mint) {
  return existing?.key ?? mint();
}

export function findEventByClientOpId(events, clientOpId) {
  if (!clientOpId) return null;
  return (events ?? []).find(event => event.clientEventId === clientOpId) ?? null;
}

export function confirmAdvanceFromEvents(events, clientOpId, targetStatus) {
  const match = findEventByClientOpId(events, clientOpId);
  if (match && (!match.toStatus || match.toStatus === targetStatus)) return 'confirmed';
  return 'conflict';
}

export function confirmCompleteFromReplay(payload) {
  const status = payload?.service?.status;
  return Boolean(payload && (status === 'pending_review' || status === 'completed') && Array.isArray(payload.links));
}

export function postExpiryCompleteOutcome({ errorCode, serviceStatus, events, clientOpId }) {
  const match = findEventByClientOpId(events, clientOpId);
  if (match) return 'confirmed';
  if (serviceStatus === 'in_progress') return 'retry';
  if (errorCode === 'INVALID_TRANSITION' && (serviceStatus === 'completed' || serviceStatus === 'pending_review')) {
    return 'reconcile';
  }
  return 'reconcile';
}

export function threadVersion(body, version) {
  return { ...body, version };
}

export function sortFifo(rows) {
  return [...rows].sort((a, b) => {
    const entity = String(a.entityId ?? '').localeCompare(String(b.entityId ?? ''));
    if (entity !== 0) return entity;
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });
}

export function cacheFreshness(fetchedAt, ttlMs, now = Date.now()) {
  const ageMs = Math.max(0, now - new Date(fetchedAt).getTime());
  return { stale: ageMs > ttlMs, ageMs };
}

export function completionUiState(input) {
  const serverConfirmedCompletion = input.serverStatus === 'pending_review' || input.serverStatus === 'completed';
  return {
    locallyCompleted: input.localComplete,
    locallyCollected: input.localCollection,
    serverConfirmedCompletion,
    serverConfirmedPayment: input.hasPayment ? input.paymentConfirmed : true,
    serverConfirmedTip: input.hasTip ? input.tipConfirmed : true
  };
}

export function shouldKeepLocalMedia(parentState) {
  return parentState === 'rejected' || parentState === 'saved' || parentState === 'waiting' || parentState === 'submitted';
}

export const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function idempotencyLikelyExpired(createdAt, now = Date.now()) {
  return now - new Date(createdAt).getTime() > IDEMPOTENCY_TTL_MS;
}
