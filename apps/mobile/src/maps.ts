import { Linking, Platform } from 'react-native';
import type { Place } from './types';

export function placeCoordinates(place: Place): { lat: number; lng: number } | null {
  const coords = place?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function navigationUrl(place: Place): string | null {
  const point = placeCoordinates(place);
  if (point) {
    return Platform.OS === 'ios'
      ? `http://maps.apple.com/?daddr=${point.lat},${point.lng}`
      : `geo:${point.lat},${point.lng}?q=${point.lat},${point.lng}`;
  }
  const address = place?.address?.trim();
  if (!address) return null;
  const encoded = encodeURIComponent(address);
  return Platform.OS === 'ios'
    ? `http://maps.apple.com/?daddr=${encoded}`
    : `geo:0,0?q=${encoded}`;
}

export async function openNavigation(place: Place): Promise<string | null> {
  const url = navigationUrl(place);
  if (!url) return 'No address or coordinates are available for navigation.';
  try {
    await Linking.openURL(url);
    return null;
  } catch {
    const address = place?.address?.trim();
    const point = placeCoordinates(place);
    const query = point ? `${point.lat},${point.lng}` : address;
    if (query) {
      await Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`);
      return null;
    }
    return 'This device cannot open a maps application for that location.';
  }
}

export async function callPhone(raw?: string | null): Promise<string | null> {
  const phone = raw?.trim();
  if (!phone) return 'No phone number is available.';
  const url = `tel:${phone.replace(/[^\d+]/g, '')}`;
  try {
    await Linking.openURL(url);
    return null;
  } catch {
    return 'This device cannot place a phone call.';
  }
}
