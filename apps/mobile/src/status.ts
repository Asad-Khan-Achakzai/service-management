export function statusTone(status: string): 'muted' | 'primary' | 'success' | 'warning' | 'danger' {
  if (status === 'completed') return 'success';
  if (status === 'cancelled') return 'danger';
  if (status === 'pending_review' || status === 'pending_assignment' || status === 'assigned') return 'warning';
  if (status === 'in_progress' || status === 'accepted' || status === 'en_route' || status === 'arrived') return 'primary';
  return 'muted';
}

export function nextDriverStatus(status: string): 'en_route' | 'arrived' | 'in_progress' | null {
  if (status === 'accepted') return 'en_route';
  if (status === 'en_route') return 'arrived';
  if (status === 'arrived') return 'in_progress';
  return null;
}

export function nextDriverLabel(status: string): string | null {
  const next = nextDriverStatus(status);
  if (next === 'en_route') return 'Start travel';
  if (next === 'arrived') return 'Mark arrived';
  if (next === 'in_progress') return 'Start work';
  return null;
}
