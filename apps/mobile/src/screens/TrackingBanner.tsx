import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { api } from '../api';
import { pendingLocationCount } from '../tracking/outbox';
import { reconcileTracking, trackingHealth, type TrackingHealth } from '../tracking/engine';
import { type } from '../theme';
import { Card } from '../ui';

function copy(health: TrackingHealth, queued: number, interruptionReason: string | null): string | null {
  if (health === 'off' && queued === 0 && !interruptionReason) return null;
  if (interruptionReason === 'auth_expired') return 'Tracking was interrupted because this login expired. Location sharing resumes after you sign in if the service is still active.';
  if (interruptionReason) return 'Tracking was interrupted. Location sharing resumes while the active service continues.';
  if (health === 'sharing') return queued > 0 ? `Service tracking is active. ${queued} location point(s) waiting to upload.` : 'Service tracking is active for the current job.';
  if (health === 'foreground_only') return 'Background location is not allowed. Tracking continues only while VSP is open.';
  if (health === 'permission_denied') return 'Location permission is denied. Restore permission to share location for the active service.';
  if (health === 'background_denied') return 'Background location is denied. Tracking continues only while VSP is open.';
  if (health === 'gps_disabled') return 'Location services are off. Turn GPS on to continue service tracking.';
  if (health === 'auth_required') return 'Sign in again to resume service tracking. Queued locations stay on this device.';
  if (queued > 0) return `${queued} location point(s) are waiting to upload.`;
  return null;
}

export function TrackingBanner() {
  const [health, setHealth] = useState<TrackingHealth>('off');
  const [queued, setQueued] = useState(0);
  const [interruptionReason, setInterruptionReason] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      await reconcileTracking().catch(() => undefined);
      const state = await api<{ interruptionReason?: string | null }>('/driver/tracking-state').catch(() => null);
      if (!alive) return;
      setHealth(trackingHealth());
      setQueued(await pendingLocationCount().catch(() => 0));
      setInterruptionReason(state?.data.interruptionReason ?? null);
    };
    tick();
    const timer = setInterval(tick, 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const message = copy(health, queued, interruptionReason);
  if (!message) return null;
  return (
    <Card>
      <Text style={type.section}>Service tracking</Text>
      <Text style={type.body}>{message}</Text>
    </Card>
  );
}
