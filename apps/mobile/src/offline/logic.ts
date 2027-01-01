export type OpState = 'saved' | 'waiting' | 'submitted' | 'confirmed' | 'rejected';

export type OutboxKind =
  | 'advance'
  | 'complete'
  | 'intake'
  | 'assign'
  | 'verify'
  | 'heartbeat';

export const IDEMPOTENT_PATHS = [
  '/services/intake',
  '/assign',
  '/verify',
  '/payments',
  '/complete',
  '/approvals/'
] as const;

export function pendingBodiesMatch(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function honorsIdempotency(path: string): boolean {
  if (path === '/services/intake' || path.endsWith('/intake')) return true;
  if (path.includes('/assign')) return true;
  if (path.includes('/verify') && !path.includes('/driver/')) return true;
  if (path.includes('/payments')) return true;
  if (path.includes('/complete')) return true;
  if (path.includes('/driver/check-in') || path.includes('/driver/check-out')) return true;
  if (path.includes('/approvals/') && path.endsWith('/decide')) return true;
  return false;
}

export function isOnlineOnlyKind(kind: string): boolean {
  return ['check-in', 'check-out', 'offer', 'expense', 'settlement', 'leave', 'payment', 'refund', 'attendance'].includes(kind);
}

export function canQueueOffline(kind: OutboxKind): boolean {
  return kind === 'advance' || kind === 'complete' || kind === 'heartbeat';
}

export function nextBackoffMs(attempts: number, capMs = 5 * 60 * 1000): number {
  const base = 1000 * 2 ** Math.max(0, attempts);
  return Math.min(capMs, base);
}

export function completeReconcile(status: string | null | undefined): 'reconcile' | 'retry' | 'unknown' {
  if (status === 'pending_review' || status === 'completed') return 'reconcile';
  if (status === 'in_progress') return 'retry';
  return 'unknown';
}

export function pendingBelongsTo(
  row: { userId?: string; companyId?: string } | null | undefined,
  current: { userId: string; companyId: string } | null
): boolean {
  return Boolean(current && row?.userId === current.userId && row?.companyId === current.companyId);
}

export function reuseKey(existing: { key?: string } | null | undefined, mint: () => string): string {
  return existing?.key ?? mint();
}

export type ServiceEventRow = {
  type?: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  at?: string;
  actorId?: string | null;
  clientEventId?: string | null;
  links?: string[] | null;
};

export function findEventByClientOpId(events: ServiceEventRow[] | undefined, clientOpId: string): ServiceEventRow | null {
  if (!clientOpId) return null;
  return (events ?? []).find(event => event.clientEventId === clientOpId) ?? null;
}

export function confirmAdvanceFromEvents(events: ServiceEventRow[] | undefined, clientOpId: string, targetStatus: string): 'confirmed' | 'conflict' {
  const match = findEventByClientOpId(events, clientOpId);
  if (match && (!match.toStatus || match.toStatus === targetStatus)) return 'confirmed';
  return 'conflict';
}

export function confirmCompleteFromReplay(payload: { service?: { status?: string }; links?: { id?: string }[] } | null | undefined): boolean {
  const status = payload?.service?.status;
  return Boolean(payload && (status === 'pending_review' || status === 'completed') && Array.isArray(payload.links));
}

export function postExpiryCompleteOutcome(input: {
  errorCode?: string | null;
  serviceStatus?: string | null;
  events?: ServiceEventRow[];
  clientOpId: string;
}): 'confirmed' | 'reconcile' | 'retry' {
  const match = findEventByClientOpId(input.events, input.clientOpId);
  if (match) return 'confirmed';
  if (input.serviceStatus === 'in_progress') return 'retry';
  if (input.errorCode === 'INVALID_TRANSITION' && (input.serviceStatus === 'completed' || input.serviceStatus === 'pending_review')) {
    return 'reconcile';
  }
  return 'reconcile';
}

export function threadVersion(body: Record<string, unknown>, version: number): Record<string, unknown> {
  return { ...body, version };
}

export function sortFifo<T extends { createdAt: string; entityId?: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const entity = String(a.entityId ?? '').localeCompare(String(b.entityId ?? ''));
    if (entity !== 0) return entity;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function cacheFreshness(fetchedAt: string, ttlMs: number, now = Date.now()): { stale: boolean; ageMs: number } {
  const ageMs = Math.max(0, now - new Date(fetchedAt).getTime());
  return { stale: ageMs > ttlMs, ageMs };
}

export const CACHE_TTL_MS: Record<string, number> = {
  services: 60_000,
  service: 30_000,
  driverJobs: 30_000,
  driverJob: 15_000,
  driverAccount: 60_000,
  presence: 30_000,
  dashboard: 30_000,
  catalogue: 5 * 60_000,
  customers: 60_000
};

export function completionUiState(input: {
  localComplete: boolean;
  localCollection: boolean;
  serverStatus?: string | null;
  paymentConfirmed: boolean;
  tipConfirmed: boolean;
  hasPayment: boolean;
  hasTip: boolean;
}): {
  locallyCompleted: boolean;
  locallyCollected: boolean;
  serverConfirmedCompletion: boolean;
  serverConfirmedPayment: boolean;
  serverConfirmedTip: boolean;
} {
  const serverConfirmedCompletion = input.serverStatus === 'pending_review' || input.serverStatus === 'completed';
  return {
    locallyCompleted: input.localComplete,
    locallyCollected: input.localCollection,
    serverConfirmedCompletion,
    serverConfirmedPayment: input.hasPayment ? input.paymentConfirmed : true,
    serverConfirmedTip: input.hasTip ? input.tipConfirmed : true
  };
}

export function shouldKeepLocalMedia(parentState: OpState | null | undefined): boolean {
  return parentState === 'rejected' || parentState === 'saved' || parentState === 'waiting' || parentState === 'submitted';
}

export const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function idempotencyLikelyExpired(createdAt: string, now = Date.now()): boolean {
  return now - new Date(createdAt).getTime() > IDEMPOTENCY_TTL_MS;
}
