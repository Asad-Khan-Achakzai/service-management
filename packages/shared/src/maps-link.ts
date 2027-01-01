/** Parse Google Maps / WhatsApp location shares into authoritative coordinates. */

export type MapsLinkResult =
  | { kind: 'coordinates'; lat: number; lng: number; sourceUrl: string }
  | { kind: 'short'; url: string }
  | { kind: 'invalid'; reason: string }
  | { kind: 'not_maps' };

const INVALID_PIN = 'This link does not contain a map pin. Paste a Google Maps location link or drop a pin.';
const INVALID_LINK = 'This Maps link is not valid. Paste a Google Maps location link or drop a pin.';
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'g.co']);
const COORD_PAIR = /^\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?$/;
const AT_COORDS = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;
const DATA_COORDS = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/;
const URL_IN_TEXT = /(?:https?:\/\/|geo:)[^\s<>"']+/gi;

export function isValidCoordinatePair(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function looksLikeMapsLink(raw: string): boolean {
  return parseMapsLink(raw).kind !== 'not_maps';
}

export function parseMapsLink(raw: string): MapsLinkResult {
  const text = raw.trim();
  if (!text) return { kind: 'not_maps' };

  const candidates = extractCandidates(text);
  if (!candidates.length) {
    return looksLikeMapsText(text) ? { kind: 'invalid', reason: INVALID_LINK } : { kind: 'not_maps' };
  }

  let sawMaps = false;
  let lastInvalid: MapsLinkResult | null = null;
  for (const candidate of candidates) {
    const parsed = parseCandidate(candidate);
    if (parsed.kind === 'coordinates' || parsed.kind === 'short') return parsed;
    if (parsed.kind === 'invalid') {
      sawMaps = true;
      lastInvalid = parsed;
    }
  }
  if (sawMaps) return lastInvalid ?? { kind: 'invalid', reason: INVALID_LINK };
  return looksLikeMapsText(text) ? { kind: 'invalid', reason: INVALID_LINK } : { kind: 'not_maps' };
}

function extractCandidates(text: string): string[] {
  const found = text.match(URL_IN_TEXT) ?? [];
  if (found.length) return found.map(trimUrl);
  if (/^geo:/i.test(text) || looksLikeMapsText(text)) return [trimUrl(text)];
  return [];
}

function trimUrl(value: string): string {
  return value.replace(/[),.;]+$/g, '');
}

function looksLikeMapsText(text: string): boolean {
  const value = text.toLowerCase();
  return (
    value.includes('maps.google.') ||
    value.includes('google.com/maps') ||
    /google\.[a-z.]+\/maps/.test(value) ||
    value.includes('maps.app.goo.gl') ||
    value.includes('goo.gl/maps') ||
    value.includes('g.co/kgs') ||
    value.startsWith('geo:')
  );
}

function parseCandidate(raw: string): MapsLinkResult {
  if (/^geo:/i.test(raw)) return parseGeoUri(raw);

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return looksLikeMapsText(raw) ? { kind: 'invalid', reason: INVALID_LINK } : { kind: 'not_maps' };
  }

  const host = normalizeHost(url.hostname);
  if (SHORT_HOSTS.has(host)) {
    if (url.protocol !== 'https:') return { kind: 'invalid', reason: INVALID_LINK };
    if (url.username || url.password) return { kind: 'invalid', reason: INVALID_LINK };
    if (url.port && url.port !== '443') return { kind: 'invalid', reason: INVALID_LINK };
    if (host === 'goo.gl' && !url.pathname.toLowerCase().startsWith('/maps')) {
      return { kind: 'invalid', reason: INVALID_LINK };
    }
    if (host === 'g.co' && !url.pathname.toLowerCase().startsWith('/kgs')) {
      return { kind: 'invalid', reason: INVALID_LINK };
    }
    return { kind: 'short', url: url.toString() };
  }

  if (!isGoogleMapsUrl(url, host)) {
    return looksLikeMapsText(raw) ? { kind: 'invalid', reason: INVALID_LINK } : { kind: 'not_maps' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { kind: 'invalid', reason: INVALID_LINK };

  const coords = coordinatesFromUrl(url);
  if (!coords) return { kind: 'invalid', reason: INVALID_PIN };
  if (!isValidCoordinatePair(coords.lat, coords.lng)) {
    return { kind: 'invalid', reason: 'Latitude must be between -90 and 90 and longitude between -180 and 180.' };
  }
  return { kind: 'coordinates', lat: coords.lat, lng: coords.lng, sourceUrl: url.toString() };
}

function parseGeoUri(raw: string): MapsLinkResult {
  const pair = raw.slice(4).split('?')[0] ?? '';
  const coords = parsePair(pair);
  if (!coords) return { kind: 'invalid', reason: INVALID_PIN };
  if (!isValidCoordinatePair(coords.lat, coords.lng)) {
    return { kind: 'invalid', reason: 'Latitude must be between -90 and 90 and longitude between -180 and 180.' };
  }
  return { kind: 'coordinates', lat: coords.lat, lng: coords.lng, sourceUrl: raw };
}

function isGoogleMapsUrl(url: URL, host: string): boolean {
  if (!isGoogleHost(host)) return false;
  if (host === 'maps.google.com' || host.startsWith('maps.google.')) return true;
  return url.pathname.toLowerCase().startsWith('/maps');
}

function isGoogleHost(host: string): boolean {
  return /^(?:www\.|maps\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host);
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

function coordinatesFromUrl(url: URL): { lat: number; lng: number } | null {
  for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'center']) {
    const value = url.searchParams.get(key);
    const coords = value ? parsePair(value) : null;
    if (coords) return coords;
  }
  const at = `${url.pathname}${url.search}${url.hash}`.match(AT_COORDS) ?? url.href.match(AT_COORDS);
  if (at) return pairFrom(at[1], at[2]);
  const data = url.href.match(DATA_COORDS);
  if (data) return pairFrom(data[1], data[2]);
  const pathPair = decodeURIComponent(url.pathname).match(/\/(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)(?:\/|$)/);
  if (pathPair) return pairFrom(pathPair[1], pathPair[2]);
  return null;
}

function parsePair(value: string): { lat: number; lng: number } | null {
  const match = decodeURIComponent(value).trim().match(COORD_PAIR);
  if (!match) return null;
  return pairFrom(match[1], match[2]);
}

function pairFrom(latRaw: string | undefined, lngRaw: string | undefined): { lat: number; lng: number } | null {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}
