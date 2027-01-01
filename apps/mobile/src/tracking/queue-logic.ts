export type LocationQueueRow = {
  clientPointId: string;
  companyId: string;
  userId: string;
  trackingSessionId?: string | null;
  lat: number;
  lng: number;
  accuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  recordedAt: string;
  sequence: number;
  source: string;
  deviceHealth?: string | null;
  state: string;
  attempts?: number;
  lastError?: string | null;
};

export function pointBelongsTo(row: { companyId: string; userId: string }, scope: { companyId: string; userId: string } | null): boolean {
  if (!scope) return false;
  return row.companyId === scope.companyId && row.userId === scope.userId;
}

export function sortLocationQueue<T extends { recordedAt: string; sequence?: number }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => {
    const time = String(left.recordedAt).localeCompare(String(right.recordedAt));
    if (time !== 0) return time;
    return Number(left.sequence ?? 0) - Number(right.sequence ?? 0);
  });
}

export function nextLocationBatch<T extends { recordedAt: string; sequence?: number; state: string }>(rows: T[], limit = 50): T[] {
  return sortLocationQueue(rows.filter(row => row.state !== 'uploaded')).slice(0, limit);
}

export function applyBatchResults<T extends { clientPointId: string; state: string; lastError?: string | null }>(
  rows: T[],
  results: { clientPointId: string; accepted?: boolean; duplicate?: boolean; reason?: string }[]
): T[] {
  const byId = new Map((results ?? []).map(item => [item.clientPointId, item]));
  return rows.map(row => {
    const result = byId.get(row.clientPointId);
    if (!result) return row;
    if (result.accepted || result.duplicate) return { ...row, state: 'uploaded', lastError: null };
    return { ...row, state: 'pending', lastError: result.reason ?? 'rejected' };
  });
}

export function shouldRetryUpload(error: { status?: number; network?: boolean } | null | undefined): boolean {
  if (!error) return true;
  if (error.network) return true;
  if (error.status === 401) return true;
  if ((error.status ?? 0) >= 500) return true;
  return false;
}
