/**
 * The single API client for the web app (plan section 11).
 *
 * - Talks to the same-origin `/api/v1` (Next rewrites proxy it to the API process).
 * - Sends cookies (`credentials: 'include'`).
 * - Normalises the `{ error: { code, message, details, requestId } }` envelope into a
 *   thrown `ApiError`.
 * - Generates `Idempotency-Key` for mutations that need it.
 */

const BASE = '/api/v1';

function readableApiMessage(message, details) {
  const detailMessages = Array.isArray(details)
    ? details.map(item => (item && typeof item.message === 'string' ? item.message.trim() : '')).filter(Boolean)
    : [];

  if (detailMessages.length && (!message || message === 'Request validation failed')) {
    return detailMessages.join(' ');
  }

  return message || detailMessages.join(' ') || '';
}

export class ApiError extends Error {
  constructor({ code, message, details, requestId, status }) {
    super(readableApiMessage(message, details) || code || 'Request failed');
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.status = status;
  }
}

export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for very old runtimes.
  return `idk-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function request(path, { method = 'GET', body, headers = {}, idempotencyKey, signal } = {}) {
  const finalHeaders = { Accept: 'application/json', ...headers };
  let payload;

  if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  } else {
    payload = body;
  }

  if (idempotencyKey) {
    finalHeaders['Idempotency-Key'] = idempotencyKey === true ? newIdempotencyKey() : idempotencyKey;
  }

  const res = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    headers: finalHeaders,
    body: payload,
    signal
  });

  const text = await res.text();
  const json = text ? JSON.parse(text) : {};

  if (!res.ok) {
    const err = json.error || {};
    throw new ApiError({
      code: err.code,
      message: err.message,
      details: err.details,
      requestId: err.requestId,
      status: res.status
    });
  }

  return json;
}

export const api = {
  get: (path, opts) => request(path, { ...opts, method: 'GET' }),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body }),
  del: (path, opts) => request(path, { ...opts, method: 'DELETE' }),
  request
};
