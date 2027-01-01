export function assignmentCopy(result: string, driverName?: string): string {
  if (result === 'offer_sent') return `Service created. Offer sent to ${driverName || 'the driver'}. Waiting for acceptance.`;
  if (result === 'queued') return 'Service created and awaiting assignment.';
  if (result === 'draft') return 'Draft saved.';
  if (result === 'driver_unavailable') return 'Service created, but the selected driver is no longer available. The job is waiting in Dispatch.';
  if (result === 'local_draft') return 'Draft saved on this device.';
  if (result === 'queued_offline') return 'Create is waiting to sync. The service is not confirmed yet.';
  if (result === 'offline_assign') return 'Assignment needs a connection. Save a draft or create without assigning when you are back online.';
  if (result === 'stale_pending') return 'A previous create is still pending. Retry that request or discard it before submitting changes.';
  return 'Result not confirmed. Checking the server.';
}

export function assignmentStateCopy(status: string, assignmentState?: string | null): string {
  if (status === 'assigned' || assignmentState === 'offered') return 'Waiting for driver acceptance';
  if (assignmentState === 'rejected') return 'Offer rejected. Job is awaiting assignment';
  if (assignmentState === 'expired') return 'Offer expired. Job is awaiting assignment';
  if (status === 'pending_assignment') return 'Awaiting assignment';
  if (status === 'accepted') return 'Driver accepted';
  return status.replaceAll('_', ' ');
}

export function landingSurface(surfaces: string[], landing?: string): 'operations' | 'driver' | 'none' {
  if (landing === 'operations' || surfaces.includes('operations')) return 'operations';
  if (landing === 'driver' || surfaces.includes('driver')) return 'driver';
  return 'none';
}
