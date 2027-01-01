import * as SecureStore from 'expo-secure-store';

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function resolveApiBase(): string {
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configuredUrl) return trimSlash(configuredUrl);

  if (__DEV__) {
    // Physical devices cannot use localhost. Set EXPO_PUBLIC_API_HOST to the Mac LAN IP
    // in apps/mobile/.env and restart Metro after the network changes.
    const host = process.env.EXPO_PUBLIC_API_HOST?.trim() || 'localhost';
    const port = process.env.EXPO_PUBLIC_API_PORT?.trim() || '4000';
    return `http://${host}:${port}/api/v1`;
  }

  return '';
}

const BASE = resolveApiBase();

function assertApiBase(): void {
  if (__DEV__) return;
  if (!BASE.startsWith('https://')) {
    throw new ApiError(0, 'CONFIG', 'Production builds require EXPO_PUBLIC_API_URL to be an HTTPS API base URL.');
  }
}

const ACCESS = 'vsp_access';
const REFRESH = 'vsp_refresh';
const DEVICE = 'vsp_device';
const TIMEOUT_MS = 25_000;

export class ApiError extends Error {
  code: string;
  status: number;
  network: boolean;
  constructor(status: number, code: string, message: string, network = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.network = network;
  }
}

export type ApiOptions = {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  assignmentIdempotencyKey?: string;
  auth?: boolean;
  timeoutMs?: number;
};

type Envelope<T> = { data: T; meta?: { nextCursor?: string | null; hasMore?: boolean; limit?: number } };

let refreshInFlight: Promise<string | null> | null = null;
const sessionListeners = new Set<(event: 'revoked') => void>();

export function onSessionEvent(listener: (event: 'revoked') => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function emitRevoked(): void {
  for (const listener of sessionListeners) listener('revoked');
}

export function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.network;
}

export function isAuthError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.code === 'UNAUTHENTICATED');
}

export async function deviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DEVICE);
  if (existing) return existing;
  const created = `device-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await SecureStore.setItemAsync(DEVICE, created);
  return created;
}

export async function saveTokens(accessToken: string, refreshToken: string): Promise<void> {
  await SecureStore.setItemAsync(ACCESS, accessToken);
  await SecureStore.setItemAsync(REFRESH, refreshToken);
}

export async function clearTokens(): Promise<void> {
  await SecureStore.deleteItemAsync(ACCESS);
  await SecureStore.deleteItemAsync(REFRESH);
}

export async function accessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS);
}

export async function refreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH);
}

export async function hasStoredSession(): Promise<boolean> {
  const [access, refresh] = await Promise.all([accessToken(), refreshToken()]);
  return Boolean(access || refresh);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  assertApiBase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    const aborted = error instanceof Error && (error.name === 'AbortError' || error.message.includes('Aborted'));
    throw new ApiError(0, aborted ? 'TIMEOUT' : 'NETWORK', aborted ? 'The request timed out. The result is not confirmed.' : 'Network unavailable. The result is not confirmed.', true);
  } finally {
    clearTimeout(timer);
  }
}

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

function errorFrom(res: Response, json: Record<string, unknown>): ApiError {
  const error = json.error as { code?: string; message?: string; details?: { message?: string }[] } | undefined;
  const details = Array.isArray(error?.details)
    ? error.details.map(item => item?.message?.trim()).filter((item): item is string => Boolean(item))
    : [];
  const message = error?.message && error.message !== 'Request validation failed'
    ? error.message
    : details.join(' ') || error?.message || 'Request failed';
  return new ApiError(res.status, error?.code ?? 'ERROR', message);
}

async function doRefresh(): Promise<string | null> {
  const refresh = await refreshToken();
  if (!refresh) {
    await clearTokens();
    emitRevoked();
    return null;
  }
  let res: Response;
  try {
    res = await fetchWithTimeout(`${BASE}/auth/token/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ refreshToken: refresh, deviceId: await deviceId() })
    }, TIMEOUT_MS);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, 'NETWORK', 'Network unavailable. The result is not confirmed.', true);
  }
  const json = await parseJson(res);
  if (res.status === 401) {
    await clearTokens();
    emitRevoked();
    return null;
  }
  if (!res.ok) throw errorFrom(res, json);
  const data = json.data as { accessToken?: string; refreshToken?: string } | undefined;
  if (!data?.accessToken || !data.refreshToken) {
    throw new ApiError(res.status, 'ERROR', 'Refresh did not return a session');
  }
  await saveTokens(data.accessToken, data.refreshToken);
  return data.accessToken;
}

export async function refreshSession(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function request<T>(path: string, options: ApiOptions, retried: boolean): Promise<Envelope<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const useAuth = options.auth !== false;
  const token = useAuth ? await accessToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.assignmentIdempotencyKey) headers['Assignment-Idempotency-Key'] = options.assignmentIdempotencyKey;
  const res = await fetchWithTimeout(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  }, options.timeoutMs ?? TIMEOUT_MS);
  if (res.status === 401 && useAuth && token && !retried) {
    const next = await refreshSession();
    if (next) return request<T>(path, options, true);
    throw new ApiError(401, 'UNAUTHENTICATED', 'Session is no longer valid');
  }
  const json = await parseJson(res);
  if (!res.ok) throw errorFrom(res, json);
  return json as Envelope<T>;
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<Envelope<T>> {
  return request<T>(path, options, false);
}

export async function apiList<T>(path: string, options: ApiOptions = {}): Promise<{ items: T[]; nextCursor: string | null; hasMore: boolean }> {
  const result = await api<T[]>(path, options);
  return {
    items: Array.isArray(result.data) ? result.data : [],
    nextCursor: result.meta?.nextCursor ?? null,
    hasMore: Boolean(result.meta?.hasMore)
  };
}

export function newKey(): string {
  return `m-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function apiBase(): string {
  return BASE;
}
