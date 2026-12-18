import { Types } from 'mongoose';
import type { TenantContext } from '../src/core/db/tenant-context';

export function systemContext(companyId: Types.ObjectId): TenantContext {
  return { companyId, actor: { type: 'system', label: 'test' } };
}

export function userContext(companyId: Types.ObjectId, userId = 'u1'): TenantContext {
  return { companyId, actor: { type: 'user', id: userId, label: `user:${userId}` } };
}

export function newCompanyId(): Types.ObjectId {
  return new Types.ObjectId();
}
