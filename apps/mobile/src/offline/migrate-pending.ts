import * as SecureStore from 'expo-secure-store';
import { enqueueOp, listOps } from './outbox';
import { offlineScope } from './db';

const LEGACY = 'vsp_pending_ops';

type LegacyOp = {
  id: string;
  kind: string;
  path: string;
  method: string;
  key: string;
  body: unknown;
  serviceId?: string;
  userId: string;
  companyId: string;
  createdAt: string;
};

export async function migrateLegacyPending(): Promise<number> {
  const scope = offlineScope();
  if (!scope) return 0;
  const raw = await SecureStore.getItemAsync(LEGACY);
  if (!raw) return 0;
  let parsed: LegacyOp[] = [];
  try {
    const value = JSON.parse(raw) as LegacyOp[];
    parsed = Array.isArray(value) ? value : [];
  } catch {
    return 0;
  }
  const existing = await listOps(scope);
  let migrated = 0;
  for (const row of parsed) {
    if (row.userId !== scope.userId || row.companyId !== scope.companyId) continue;
    if (existing.some(item => item.idempotencyKey === row.key || item.id === row.id)) continue;
    await enqueueOp({
      kind: row.kind,
      path: row.path,
      method: row.method,
      entityId: row.serviceId ?? null,
      body: row.body,
      idempotencyKey: row.key,
      clientOpId: row.key
    });
    migrated += 1;
  }
  const remaining = parsed.filter(row => row.userId !== scope.userId || row.companyId !== scope.companyId);
  if (remaining.length === 0) await SecureStore.deleteItemAsync(LEGACY);
  else await SecureStore.setItemAsync(LEGACY, JSON.stringify(remaining));
  return migrated;
}
