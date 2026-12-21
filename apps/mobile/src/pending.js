export function completeReconcile(status) {
  if (status === 'pending_review' || status === 'completed') return 'committed';
  if (status === 'in_progress') return 'retry';
  return 'unknown';
}

export function reuseKey(existing, mint) {
  return existing?.key ?? mint();
}
