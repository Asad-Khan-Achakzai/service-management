import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isPlatformPermission, type PermissionKey } from '@vsp/shared';
import { config } from '../../config/env';
import { AppError } from '../../core/errors';
import { runWithTenant } from '../../core/db/tenant-context';
import type { Principal } from '../../modules/access/principal';

const buckets = new Map<string, number[]>();
const WINDOW_MS = 15 * 60 * 1000;

export function resetRateLimits(): void {
  buckets.clear();
}

/** Fixed-window counter. Enough for one API process; a second instance has its own window. */
export function rateLimit(key: string, limit = config.rateLimitLogin): void {
  const now = Date.now();
  const recent = (buckets.get(key) ?? []).filter(ts => now - ts < WINDOW_MS);
  if (recent.length >= limit) {
    throw new AppError('RATE_LIMITED', 'Too many attempts. Try again later.');
  }
  recent.push(now);
  buckets.set(key, recent);
}

/**
 * Browsers send Origin on cross-site POSTs. Same-origin and non-browser clients
 * (tests, native bearer calls) are allowed. A present, foreign Origin is rejected.
 */
export function csrfOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const origin = req.header('origin');
  if (origin && origin !== config.webOrigin) {
    next(new AppError('FORBIDDEN', 'Cross-origin request rejected'));
    return;
  }
  next();
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(config.sessionCookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
    maxAge: config.sessionTtlHours * 60 * 60 * 1000
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(config.sessionCookieName, { path: '/' });
}

export const SUPPORT_COOKIE_NAME = 'vsp_support';

export function setSupportCookie(res: Response, accessId: string, expiresAt: Date): void {
  res.cookie(SUPPORT_COOKIE_NAME, accessId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
    maxAge: Math.max(0, expiresAt.getTime() - Date.now())
  });
}

export function clearSupportCookie(res: Response): void {
  res.clearCookie(SUPPORT_COOKIE_NAME, { path: '/' });
}

function requestPath(req: Request): string {
  return req.originalUrl.split('?')[0] ?? '';
}

/** Company mutations stay blocked for an approved support grant, including routes that only require a login. */
export const enforceSupportReadOnly: RequestHandler = (req, _res, next) => {
  if (!req.auth?.supportReadOnly) {
    next();
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const path = requestPath(req);
  if (path.endsWith('/auth/logout') || path.includes('/platform/')) {
    next();
    return;
  }
  next(new AppError('FORBIDDEN', 'Support access is read-only'));
};

function isSafeWhileChallenged(req: Request): boolean {
  const path = req.originalUrl.split('?')[0] ?? '';
  return path.endsWith('/auth/me') || path.endsWith('/auth/logout') || path.includes('/auth/challenges/');
}

export function bindPrincipal(req: Request, principal: Principal, next: NextFunction): void {
  req.auth = principal;
  if (!principal.companyId) {
    next();
    return;
  }
  runWithTenant(
    {
      companyId: principal.companyId,
      actor: { type: principal.realm === 'platform' ? 'platform' : 'user', id: principal.userId, label: principal.label },
      requestId: req.id,
      ip: req.ip
    },
    () => next()
  );
}

export function requirePermission(permission: PermissionKey | PermissionKey[]): RequestHandler {
  const keys = Array.isArray(permission) ? permission : [permission];
  return (req, res, next) => {
    const auth = req.auth;
    if (!auth) {
      next(AppError.unauthenticated());
      return;
    }
    if (auth.pendingChallenge && !isSafeWhileChallenged(req)) {
      next(new AppError('FORBIDDEN', 'This session is waiting for a sign-in challenge'));
      return;
    }
    const platformRoute = keys.some(key => isPlatformPermission(key));
    if (auth.supportReadOnly && !platformRoute && req.method !== 'GET' && req.method !== 'HEAD') {
      next(new AppError('FORBIDDEN', 'Support access is read-only'));
      return;
    }
    if (platformRoute && auth.realm !== 'platform') {
      next(AppError.forbidden());
      return;
    }
    if (auth.supportReadOnly && !platformRoute && (req.method === 'GET' || req.method === 'HEAD')) {
      next();
      return;
    }
    if (!keys.some(key => auth.permissions.has(key))) {
      next(AppError.forbidden());
      return;
    }
    next();
  };
}

export function devOnly<T>(value: T): T | undefined {
  return config.isProduction ? undefined : value;
}
