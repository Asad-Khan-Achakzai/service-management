import { AsyncLocalStorage } from 'node:async_hooks';
import { Types } from 'mongoose';
import { AppError } from '../errors';

export interface Actor {
  /** `user` = authenticated request; `system` = background job; `platform` = platform-realm operator. */
  type: 'user' | 'system' | 'platform';
  id?: string;
  label: string;
}

export interface TenantContext {
  companyId: Types.ObjectId;
  actor: Actor;
  requestId?: string;
  ip?: string;
}

const globalStore = globalThis as { __vspTenantStorage?: AsyncLocalStorage<TenantContext> };
const storage = globalStore.__vspTenantStorage ?? new AsyncLocalStorage<TenantContext>();
globalStore.__vspTenantStorage = storage;

/** Run `fn` with a company-scoped context. Tenant models read `companyId` from here. */
export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * Run `fn` as a background job for one company. The actor is a named system actor so
 * audit entries show which job acted. Scheduler ticks must enqueue one job per company
 * rather than running an unscoped query (plan section 13).
 */
export function runAsSystem<T>(companyId: Types.ObjectId | string, jobType: string, fn: () => T): T {
  return storage.run(
    {
      companyId: toObjectId(companyId),
      actor: { type: 'system', label: `job:${jobType}` }
    },
    fn
  );
}

export function getTenantContext(): TenantContext | undefined {
  return storage.getStore();
}

export function requireTenantContext(): TenantContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new AppError('TENANT_CONTEXT_MISSING', 'A tenant-scoped operation ran without a tenant context');
  }
  return ctx;
}

export function toObjectId(value: Types.ObjectId | string): Types.ObjectId {
  return typeof value === 'string' ? new Types.ObjectId(value) : value;
}
