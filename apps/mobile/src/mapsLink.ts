import { parseMapsLink } from '@vsp/shared';
import { api } from './api';

export function placeSummary(address: string, lat: number | null, lng: number | null, empty: string): string {
  if (lat == null || lng == null) return address || empty;
  const coords = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  return address ? `${address} · ${coords}` : coords;
}

export async function resolveMapsLinkInput(raw: string, online: boolean): Promise<{ lat: number; lng: number }> {
  const parsed = parseMapsLink(raw);
  if (parsed.kind === 'coordinates') return { lat: parsed.lat, lng: parsed.lng };
  if (parsed.kind === 'short') {
    if (!online) throw new Error('Connect to resolve this short Maps link.');
    const result = await api<{ lat: number; lng: number }>('/maps/resolve-link', {
      method: 'POST',
      body: { url: parsed.url }
    });
    return { lat: result.data.lat, lng: result.data.lng };
  }
  if (parsed.kind === 'invalid') throw new Error(parsed.reason);
  throw new Error('Paste a Google Maps or WhatsApp location link.');
}
