import * as Location from 'expo-location';

export type GpsFix = { lat: number; lng: number; accuracy: number | null };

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
