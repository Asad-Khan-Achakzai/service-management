import { api, deviceId, isAuthError, isNetworkError } from '../api';
import { markLocationResults, pendingLocationBatch } from './outbox';
import { shouldRetryUpload } from './queue-logic';

export async function flushLocationOutbox(): Promise<{ uploaded: number; remaining: number }> {
  let uploaded = 0;
  for (let i = 0; i < 20; i += 1) {
    const batch = await pendingLocationBatch(50);
    if (batch.length === 0) break;
    try {
      const device = await deviceId();
      const response = await api<{ results: { clientPointId: string; accepted?: boolean; duplicate?: boolean; reason?: string }[] }>('/driver/heartbeats', {
        method: 'POST',
        body: {
          points: batch.map(row => ({
            lat: row.lat,
            lng: row.lng,
            accuracy: row.accuracy ?? undefined,
            heading: row.heading ?? undefined,
            speed: row.speed ?? undefined,
            recordedAt: row.recordedAt,
            sequence: row.sequence,
            clientPointId: row.clientPointId,
            source: row.source,
            deviceId: device,
            deviceHealth: row.deviceHealth ?? undefined
          }))
        }
      });
      const results = response.data.results ?? [];
      await markLocationResults(results);
      uploaded += results.filter(item => item.accepted || item.duplicate).length;
      if (results.every(item => !item.accepted && !item.duplicate)) break;
    } catch (error) {
      if (isAuthError(error) || isNetworkError(error) || shouldRetryUpload(error as { status?: number; network?: boolean })) {
        break;
      }
      break;
    }
  }
  const remaining = (await pendingLocationBatch(50)).length;
  return { uploaded, remaining };
}
