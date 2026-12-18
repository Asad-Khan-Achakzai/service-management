import type { ClientSession } from 'mongoose';
import { getTenantContext } from '../db/tenant-context';
import { AuditLog, type AuditDoc } from './audit.model';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Write an audit entry. Must run inside the same transaction as the change it records,
 * so a rolled-back change leaves no audit trail (plan section 13). The actor, company,
 * request id and ip are taken from the active tenant context when present.
 */
export async function writeAudit(session: ClientSession, entry: AuditEntry): Promise<void> {
  const ctx = getTenantContext();
  const doc: AuditDoc = {
    companyId: ctx?.companyId ?? null,
    actor: ctx?.actor ?? { type: 'system', label: 'unknown' },
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    before: entry.before,
    after: entry.after,
    requestId: ctx?.requestId,
    ip: ctx?.ip,
    at: new Date()
  };
  await AuditLog.create([doc] as any, { session });
}
