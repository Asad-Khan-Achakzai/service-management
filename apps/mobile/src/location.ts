import * as Location from 'expo-location';

export type GpsFix = { lat: number; lng: number; accuracy: number | null };

export type LocationState =
  | 'undetermined'
  | 'denied'
  | 'granted-foreground'
  | 'services-disabled'
  | 'acquiring'
  | 'fresh'
  | 'stale'
  | 'offline'
  | 'unavailable';

export async function locationPermissionState(): Promise<LocationState> {
  const services = await Location.hasServicesEnabledAsync();
  if (!services) return 'services-disabled';
  const permission = await Location.getForegroundPermissionsAsync();
  if (permission.status === 'undetermined') return 'undetermined';
  if (permission.status !== 'granted') return 'denied';
  return 'granted-foreground';
}

export async function readGps(required: boolean): Promise<GpsFix | null> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (permission.status !== 'granted') {
    if (required) throw new Error('Location permission is required by company policy.');
    return null;
  }
  try {
    const point = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return {
      lat: point.coords.latitude,
      lng: point.coords.longitude,
      accuracy: point.coords.accuracy ?? null
    };
  } catch {
    if (required) throw new Error('A GPS fix could not be read.');
    return null;
  }
}

export async function geocodeAddress(query: string): Promise<GpsFix | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const permission = await Location.requestForegroundPermissionsAsync();
  if (permission.status !== 'granted') return null;
  const results = await Location.geocodeAsync(trimmed);
  const first = results[0];
  if (!first) return null;
  return { lat: first.latitude, lng: first.longitude, accuracy: null };
}

export async function reverseGeocodePlace(lat: number, lng: number): Promise<string | null> {
  try {
    const rows = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
    const first = rows[0];
    if (!first) return null;
    return [first.name, first.street, first.city, first.region].filter(Boolean).join(', ') || null;
  } catch {
    return null;
  }
}

export function presenceStale(lastHeartbeatAt?: string | null, recordedAt?: string | null, staleAfterSeconds = 120): boolean {
  const stamp = recordedAt || lastHeartbeatAt;
  if (!stamp) return true;
  return (Date.now() - new Date(stamp).getTime()) / 1000 > staleAfterSeconds;
}
