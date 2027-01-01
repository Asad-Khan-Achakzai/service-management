import { api, ApiError, isNetworkError } from '../api';
import { reconcileTracking } from '../tracking/engine';
import { incomingOfferNative } from '../push/native';
import { stopOfferSound } from './sound';

export type DriverOffer = {
  id: string;
  serviceId: string;
  state: string;
  closeReason: string | null;
  open: boolean;
  offeredAt: string;
  expiresAt: string;
  serverTime: string;
  service: {
    reference: string;
    title?: string | null;
    type?: string | null;
    location?: { address?: string | null } | null;
    destination?: { address?: string | null } | null;
    distanceKm?: number | null;
    vehicle?: { make?: string | null; model?: string | null } | null;
  };
};

export async function loadOffer(assignmentId: string): Promise<DriverOffer> {
  return (await api<DriverOffer>(`/driver/offers/${assignmentId}`)).data;
}

export async function markSeen(assignmentId: string): Promise<void> {
  await api(`/driver/offers/${assignmentId}/seen`, { method: 'POST' }).catch(() => undefined);
}

export async function answerOffer(assignmentId: string, decision: 'accepted' | 'rejected', reason?: string): Promise<{ state: string; serviceId?: string }> {
  try {
    const result = await api<{ id: string; serviceId: string; state: string }>(`/driver/assignments/${assignmentId}/respond`, {
      method: 'POST',
      body: decision === 'rejected' ? { decision, reason } : { decision }
    });
    await stopOfferSound();
    incomingOfferNative.stopOffer(assignmentId);
    if (decision === 'accepted') await reconcileTracking().catch(() => undefined);
    return result.data;
  } catch (error) {
    if (isNetworkError(error)) throw new Error('No connection. Your response has not been sent.');
    // A lost reply is not an answer. Read the offer before showing a result.
    if (error instanceof ApiError && error.status >= 500) {
      const current = await loadOffer(assignmentId).catch(() => null);
      if (current && !current.open) return { state: current.state, serviceId: current.serviceId };
      throw new Error('Checking whether your response was received.');
    }
    throw error;
  }
}
