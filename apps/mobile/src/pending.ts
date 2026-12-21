import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, ApiError, isNetworkError, newKey } from './api';

const STORE = 'vsp_pending_ops';

export type PendingKind = 'complete' | 'intake' | 'assign' | 'verify';

export type PendingOperation = {
  id: string;
  kind: PendingKind;
  path: string;
  method: string;
  key: string;
  body: unknown;
  serviceId?: string;
  createdAt: string;
};

export function completeReconcile(status: string | null | undefined): 'committed' | 'retry' | 'unknown' {
  if (status === 'pending_review' || status === 'completed') return 'committed';
  if (status === 'in_progress') return 'retry';
  return 'unknown';
}

export async function listPending(): Promise<PendingOperation[]> {
  const raw = await AsyncStorage.getItem(STORE);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as PendingOperation[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAll(rows: PendingOperation[]): Promise<void> {
  await AsyncStorage.setItem(STORE, JSON.stringify(rows));
}

export async function getPending(kind: PendingKind, serviceId?: string): Promise<PendingOperation | null> {
  const rows = await listPending();
  return rows.find(row => row.kind === kind && (serviceId ? row.serviceId === serviceId : true)) ?? null;
}

export async function savePending(operation: PendingOperation): Promise<PendingOperation> {
  const rows = await listPending();
  const next = rows.filter(row => row.id !== operation.id && !(row.kind === operation.kind && row.serviceId && row.serviceId === operation.serviceId));
  next.push(operation);
  await writeAll(next);
  return operation;
}

export async function clearPending(id: string): Promise<void> {
  const rows = await listPending();
  await writeAll(rows.filter(row => row.id !== id));
}

export async function clearPendingFor(kind: PendingKind, serviceId?: string): Promise<void> {
  const rows = await listPending();
  await writeAll(rows.filter(row => !(row.kind === kind && (serviceId ? row.serviceId === serviceId : true))));
}

export async function clearAllPending(): Promise<void> {
  await AsyncStorage.removeItem(STORE);
}

export function beginOperation(input: Omit<PendingOperation, 'id' | 'key' | 'createdAt'> & { key?: string }): PendingOperation {
  return {
    ...input,
    id: `${input.kind}:${input.serviceId ?? 'new'}:${Date.now()}`,
    key: input.key ?? newKey(),
    createdAt: new Date().toISOString()
  };
}

export async function sendPending<T>(operation: PendingOperation): Promise<T> {
  await savePending(operation);
  try {
    const result = await api<T>(operation.path, {
      method: operation.method,
      body: operation.body,
      idempotencyKey: operation.key
    });
    await clearPending(operation.id);
    return result.data;
  } catch (error) {
    if (isNetworkError(error) || (error instanceof ApiError && error.status >= 500)) {
      throw error;
    }
    if (error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED') {
      throw error;
    }
    if (error instanceof ApiError && (error.code === 'STALE_VERSION' || error.code === 'OVERPAYMENT' || error.code === 'POSSIBLE_DUPLICATE_PAYMENT' || error.code === 'VALIDATION' || error.code === 'INVALID_TRANSITION')) {
      await clearPending(operation.id);
    }
    throw error;
  }
}

export async function reconcileComplete(serviceId: string): Promise<{
  outcome: 'none' | 'committed' | 'retry' | 'unknown';
  operation: PendingOperation | null;
  status: string | null;
}> {
  const operation = await getPending('complete', serviceId);
  if (!operation) return { outcome: 'none', operation: null, status: null };
  try {
    const detail = await api<{ status: string }>(`/driver/services/${serviceId}`);
    const outcome = completeReconcile(detail.data.status);
    if (outcome === 'committed') {
      await clearPending(operation.id);
      return { outcome, operation: null, status: detail.data.status };
    }
    return { outcome, operation, status: detail.data.status };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { outcome: 'unknown', operation, status: null };
    }
    throw error;
  }
}
