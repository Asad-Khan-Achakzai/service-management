export function pointBelongsTo(row, scope) {
  if (!scope) return false;
  return row.companyId === scope.companyId && row.userId === scope.userId;
}

export function sortLocationQueue(rows) {
  return [...rows].sort((left, right) => {
    const time = String(left.recordedAt).localeCompare(String(right.recordedAt));
    if (time !== 0) return time;
    return Number(left.sequence ?? 0) - Number(right.sequence ?? 0);
  });
}

export function nextLocationBatch(rows, limit = 50) {
  return sortLocationQueue(rows.filter(row => row.state !== 'uploaded')).slice(0, limit);
}

export function applyBatchResults(rows, results) {
  const byId = new Map((results ?? []).map(item => [item.clientPointId, item]));
  return rows.map(row => {
    const result = byId.get(row.clientPointId);
    if (!result) return row;
    if (result.accepted || result.duplicate) return { ...row, state: 'uploaded', lastError: null };
    return { ...row, state: 'pending', lastError: result.reason ?? 'rejected' };
  });
}

export function shouldRetryUpload(error) {
  if (!error) return true;
  if (error.network) return true;
  if (error.status === 401) return true;
  if (error.status >= 500) return true;
  return false;
}
