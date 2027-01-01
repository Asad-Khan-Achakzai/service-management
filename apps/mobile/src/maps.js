/**
 * @param {{ coordinates?: number[] | null } | null | undefined} place
 * @returns {{ lat: number, lng: number } | null}
 */
export function placeCoordinates(place) {
  const coords = place?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

/**
 * @param {{ address?: string | null, coordinates?: number[] | null } | null | undefined} place
 * @param {string} [os]
 * @returns {string | null}
 */
export function navigationUrl(place, os = 'android') {
  const point = placeCoordinates(place);
  if (point) {
    return os === 'ios'
      ? `http://maps.apple.com/?daddr=${point.lat},${point.lng}`
      : `geo:${point.lat},${point.lng}?q=${point.lat},${point.lng}`;
  }
  const address = place?.address?.trim();
  if (!address) return null;
  const encoded = encodeURIComponent(address);
  return os === 'ios'
    ? `http://maps.apple.com/?daddr=${encoded}`
    : `geo:0,0?q=${encoded}`;
}
