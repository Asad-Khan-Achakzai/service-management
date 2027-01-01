import { Alert } from 'react-native';
import { countPendingOps, clearScopeData, offlineScope, type Scope } from './db';
import { listOpenOps } from './outbox';
import { runSync } from './sync';

export type PurgeDecision = 'cleared' | 'kept' | 'cancelled';

export async function pendingSummary(scope: Scope | null = offlineScope()): Promise<string[]> {
  if (!scope) return [];
  const rows = await listOpenOps(scope);
  return rows.map(row => `${row.kind}${row.entityId ? ` · ${row.entityId}` : ''} · ${row.state}${row.lastError ? ` · ${row.lastError}` : ''}`);
}

export async function confirmAndMaybePurge(options: {
  online: boolean;
  discardConfirmedOnly?: boolean;
}): Promise<PurgeDecision> {
  const scope = offlineScope();
  if (!scope) return 'cleared';
  if (options.online) {
    await runSync().catch(() => undefined);
  }
  const pending = await countPendingOps(scope);
  if (pending === 0) {
    await clearScopeData(scope, { includeOutbox: true });
    return 'cleared';
  }
  const lines = await pendingSummary(scope);
  return new Promise(resolve => {
    Alert.alert(
      'Unsynced work is still on this device',
      `These operations are not confirmed by the server:\n\n${lines.join('\n')}\n\nSigning out can keep them for this account, or discard them. They will not be deleted silently.`,
      [
        { text: 'Stay signed in', style: 'cancel', onPress: () => resolve('cancelled') },
        {
          text: 'Keep unsynced work',
          onPress: async () => {
            await clearScopeData(scope, { includeOutbox: false });
            resolve('kept');
          }
        },
        {
          text: 'Discard unsynced work',
          style: 'destructive',
          onPress: async () => {
            await clearScopeData(scope, { includeOutbox: true });
            resolve('cleared');
          }
        }
      ]
    );
  });
}

export async function confirmExplicitLocalDelete(): Promise<boolean> {
  const pending = await countPendingOps();
  if (pending === 0) {
    const scope = offlineScope();
    if (scope) await clearScopeData(scope, { includeOutbox: true });
    return true;
  }
  const lines = await pendingSummary();
  return new Promise(resolve => {
    Alert.alert(
      'Delete local data?',
      `Unsynced business operations will be removed:\n\n${lines.join('\n')}`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const scope = offlineScope();
            if (scope) await clearScopeData(scope, { includeOutbox: true });
            resolve(true);
          }
        }
      ]
    );
  });
}
