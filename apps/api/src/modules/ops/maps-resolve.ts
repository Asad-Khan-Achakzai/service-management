import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { parseMapsLink } from '@vsp/shared';
import { AppError } from '../../core/errors';

const MAX_HOPS = 5;
const HOP_TIMEOUT_MS = 4000;
const TOTAL_TIMEOUT_MS = 10000;
const MAX_URL_LENGTH = 2048;
const ALLOWED_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'g.co']);

export type ResolvedMapsLink = { lat: number; lng: number; resolvedUrl: string };

export type LookupRecord = { address: string; family: number };

export type ResolveHop = {
  status: number;
  location?: string | null;
};

export type MapsResolveDeps = {
  lookup?: (hostname: string) => Promise<LookupRecord[]>;
  request?: (input: { url: URL; address: string; family: number }) => Promise<ResolveHop>;
};

export async function resolveMapsLink(raw: string, deps: MapsResolveDeps = {}): Promise<ResolvedMapsLink> {
  const parsed = parseMapsLink(raw);
  if (parsed.kind === 'coordinates') {
    return { lat: parsed.lat, lng: parsed.lng, resolvedUrl: parsed.sourceUrl };
  }
  if (parsed.kind !== 'short') {
    throw new AppError('VALIDATION', parsed.kind === 'invalid' ? parsed.reason : 'Paste a Google Maps location link.');
  }

  const started = Date.now();
  let current = assertSafeUrl(parsed.url);
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    if (Date.now() - started > TOTAL_TIMEOUT_MS) {
      throw new AppError('VALIDATION', 'The Maps link took too long to resolve.');
    }
    const records = await resolvePublicAddresses(current.hostname, deps.lookup);
    const chosen = records[0];
    if (!chosen) throw new AppError('VALIDATION', 'The Maps link could not be resolved.');
    const response = await (deps.request ?? requestPinned)({ url: current, address: chosen.address, family: chosen.family });
    if (response.status >= 300 && response.status < 400) {
      if (!response.location) throw new AppError('VALIDATION', 'The Maps link redirected without a destination.');
      current = assertSafeUrl(new URL(response.location, current).toString(), { allowMaps: true });
      const next = parseMapsLink(current.toString());
      if (next.kind === 'coordinates') {
        return { lat: next.lat, lng: next.lng, resolvedUrl: next.sourceUrl };
      }
      continue;
    }
    const finalParsed = parseMapsLink(current.toString());
    if (finalParsed.kind === 'coordinates') {
      return { lat: finalParsed.lat, lng: finalParsed.lng, resolvedUrl: finalParsed.sourceUrl };
    }
    throw new AppError('VALIDATION', 'This link does not contain a map pin. Paste a Google Maps location link or drop a pin.');
  }
  throw new AppError('VALIDATION', 'The Maps link redirected too many times.');
}

export function isPrivateAddress(address: string): boolean {
  const value = address.trim().toLowerCase();
  if (!value) return true;
  if (value.startsWith('::ffff:')) return isPrivateAddress(value.slice(7));
  const family = isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('fe80:') || value.startsWith('fec0:')) return true;
    if (value.startsWith('fc') || value.startsWith('fd')) return true;
    if (value.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function assertSafeUrl(raw: string, options: { allowMaps?: boolean } = {}): URL {
  if (raw.length > MAX_URL_LENGTH) throw new AppError('VALIDATION', 'The Maps link is too long.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError('VALIDATION', 'This Maps link is not valid. Paste a Google Maps location link or drop a pin.');
  }
  if (url.protocol !== 'https:') throw new AppError('VALIDATION', 'Maps links must use HTTPS.');
  if (url.username || url.password) throw new AppError('VALIDATION', 'Maps links cannot include credentials.');
  if (url.port && url.port !== '443') throw new AppError('VALIDATION', 'Maps links must use the default HTTPS port.');
  const host = url.hostname.trim().toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AppError('VALIDATION', 'The Maps link resolved to a blocked address.');
  }
  if (isIP(host) && isPrivateAddress(host)) {
    throw new AppError('VALIDATION', 'The Maps link resolved to a blocked address.');
  }
  const mapsHost = /^(?:www\.|maps\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host);
  if (ALLOWED_HOSTS.has(host)) return url;
  if (options.allowMaps && mapsHost) return url;
  throw new AppError('VALIDATION', 'Only Google Maps links can be resolved.');
}

async function resolvePublicAddresses(hostname: string, lookup = defaultLookup): Promise<LookupRecord[]> {
  let records: LookupRecord[];
  try {
    records = await lookup(hostname);
  } catch {
    throw new AppError('VALIDATION', 'The Maps link could not be resolved.');
  }
  if (!records.length) throw new AppError('VALIDATION', 'The Maps link could not be resolved.');
  if (records.some(record => !isIP(record.address) || isPrivateAddress(record.address))) {
    throw new AppError('VALIDATION', 'The Maps link resolved to a blocked address.');
  }
  return records;
}

async function defaultLookup(hostname: string): Promise<LookupRecord[]> {
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows.map(row => ({ address: row.address, family: row.family }));
}

function requestPinned(input: { url: URL; address: string; family: number }): Promise<ResolveHop> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: input.address,
        family: input.family,
        servername: input.url.hostname,
        path: `${input.url.pathname}${input.url.search}`,
        method: 'GET',
        headers: {
          Host: input.url.host,
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': 'VSP-maps-resolver'
        },
        timeout: HOP_TIMEOUT_MS
      },
      res => {
        res.resume();
        resolve({
          status: res.statusCode ?? 0,
          location: typeof res.headers.location === 'string' ? res.headers.location : null
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new AppError('VALIDATION', 'The Maps link took too long to resolve.'));
    });
    req.on('error', () => reject(new AppError('VALIDATION', 'The Maps link could not be resolved.')));
    req.end();
  });
}
