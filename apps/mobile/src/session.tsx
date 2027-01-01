import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { api, clearTokens, deviceId, hasStoredSession, isAuthError, isNetworkError, onSessionEvent, saveTokens } from './api';
import { readKv, writeKv } from './offline/cache';
import { encryptionKeyAvailable, resetEncryptionKey } from './offline/crypto';
import { openOfflineDb, recoverFromMigrationFailure, setOfflineScope } from './offline/db';
import { mediaBytesUsed, MEDIA_CAP_BYTES } from './offline/files';
import { migrateLegacyPending } from './offline/migrate-pending';
import { confirmAndMaybePurge } from './offline/purge';
import { resumeSyncAfterAuth, runSync } from './offline/sync';
import { ensureTrackingRuntime, reconcileTracking, stopTracking } from './tracking/engine';
import { reconcilePendingCompletes, setPendingScope } from './pending';
import { queryClient } from './query';
import type { Workspace } from './types';
import { currencyFromWorkspace, type MoneyConfig } from './money';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type SessionStatus = 'booting' | 'signedOut' | 'offline' | 'error' | 'ready';

type SessionValue = {
  status: SessionStatus;
  workspace: Workspace | null;
  online: boolean;
  stale: boolean;
  money: MoneyConfig;
  message: string;
  login: (identifier: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

async function loadWorkspace(): Promise<Workspace> {
  const result = await api<Workspace>('/auth/workspace');
  return result.data;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('booting');
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [online, setOnline] = useState(true);
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState('');

  const applyWorkspace = useCallback((next: Workspace) => {
    const userId = next.user.id;
    const companyId = next.user.companyId ?? next.company?.id ?? null;
    if (userId && companyId) {
      setPendingScope({ userId, companyId });
      setOfflineScope({ userId, companyId });
    }
    setWorkspace(next);
    setStatus('ready');
    setStale(false);
    setMessage('');
    queryClient.setQueryData(['workspace'], next);
    writeKv('workspace', next).catch(() => undefined);
    if (userId && companyId) {
      AsyncStorage.setItem('vsp_last_scope', JSON.stringify({ userId, companyId })).catch(() => undefined);
      AsyncStorage.setItem(`vsp_workspace_cache:${companyId}:${userId}`, JSON.stringify(next)).catch(() => undefined);
    }
    AsyncStorage.removeItem('vsp_workspace_cache').catch(() => undefined);
    migrateLegacyPending().catch(() => undefined);
    reconcilePendingCompletes().catch(() => undefined);
    if (next.hasDriverProfile) {
      ensureTrackingRuntime().catch(() => undefined);
      reconcileTracking().catch(() => undefined);
    }
  }, []);

  const boot = useCallback(async () => {
    try {
      await openOfflineDb();
    } catch {
      await recoverFromMigrationFailure();
    }
    if (!(await encryptionKeyAvailable())) {
      await resetEncryptionKey().catch(() => undefined);
    }
    const used = await mediaBytesUsed().catch(() => 0);
    if (used > MEDIA_CAP_BYTES) {
      setMessage('Local media storage is full. Sync pending work or remove files before capturing more.');
    }
    const stored = await hasStoredSession();
    if (!stored) {
      setPendingScope(null);
      setOfflineScope(null);
      setWorkspace(null);
      setStatus('signedOut');
      setMessage('');
      return;
    }
    try {
      applyWorkspace(await loadWorkspace());
    } catch (error) {
      if (isAuthError(error)) {
        await clearTokens();
        setPendingScope(null);
        setOfflineScope(null);
        queryClient.clear();
        setWorkspace(null);
        setStatus('signedOut');
        setMessage('Your session is no longer valid. Sign in again.');
        return;
      }
      if (isNetworkError(error)) {
        const lastScopeRaw = await AsyncStorage.getItem('vsp_last_scope');
        const lastScope = lastScopeRaw ? JSON.parse(lastScopeRaw) as { userId: string; companyId: string } : null;
        if (lastScope) {
          setPendingScope(lastScope);
          setOfflineScope(lastScope);
        }
        const cachedRaw = lastScope ? await AsyncStorage.getItem(`vsp_workspace_cache:${lastScope.companyId}:${lastScope.userId}`) : null;
        const cached = workspace ?? (cachedRaw ? JSON.parse(cachedRaw) as Workspace : await readKv<Workspace>('workspace').catch(() => null));
        if (cached) {
          applyWorkspace(cached);
          setStale(true);
          setMessage('You are offline. Cached jobs are shown. Attendance and money posting stay online.');
          return;
        }
        setWorkspace(current => {
          setStatus(current ? 'ready' : 'offline');
          setStale(Boolean(current));
          return current;
        });
        setMessage('You are offline. Job and money actions are disabled until the connection returns.');
        return;
      }
      setWorkspace(current => {
        setStatus(current ? 'ready' : 'error');
        return current;
      });
      setMessage(error instanceof Error ? error.message : 'Workspace could not be loaded.');
    }
  }, [applyWorkspace]);

  useEffect(() => {
    boot().catch(() => undefined);
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') boot().catch(() => undefined);
    });
    const net = NetInfo.addEventListener(state => {
      const connected = Boolean(state.isConnected && state.isInternetReachable !== false);
      setOnline(connected);
      if (connected) {
        resumeSyncAfterAuth();
        runSync().catch(() => undefined);
        boot().catch(() => undefined);
      }
    });
    const timer = setInterval(() => {
      runSync().catch(() => undefined);
    }, 30_000);
    const stop = onSessionEvent(event => {
      if (event === 'revoked') {
        stopTracking({ flush: false }).catch(() => undefined);
        setPendingScope(null);
        setOfflineScope(null);
        queryClient.clear();
        setWorkspace(null);
        setStatus('signedOut');
        setMessage('Your session is no longer valid. Sign in again.');
      }
    });
    return () => {
      app.remove();
      net();
      clearInterval(timer);
      stop();
    };
  }, [boot]);

  const login = useCallback(async (identifier: string, password: string) => {
    const result = await api<{ accessToken: string; refreshToken: string }>('/auth/token', {
      method: 'POST',
      auth: false,
      body: { identifier: identifier.trim(), password, deviceId: await deviceId() }
    });
    await saveTokens(result.data.accessToken, result.data.refreshToken);
    try {
      applyWorkspace(await loadWorkspace());
    } catch (error) {
      if (isNetworkError(error)) {
        setStatus('offline');
        setMessage('Signed in, but the workspace could not be loaded. Retry when you are online.');
        return;
      }
      throw error;
    }
  }, [applyWorkspace]);

  const logout = useCallback(async () => {
    try {
      const tracking = await api<{ trackingMode: string }>('/driver/tracking-state');
      if (tracking.data.trackingMode === 'service') {
        setMessage('Finish or wait for a manager to cancel the active service before signing out.');
        return;
      }
    } catch {
      /* tracking-state may be unavailable; the API still blocks logout during a service */
    }
    const decision = await confirmAndMaybePurge({ online });
    if (decision === 'cancelled') return;
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        setMessage('Finish or wait for a manager to cancel the active service before signing out.');
        return;
      }
    }
    await stopTracking({ flush: false });
    const push = await import('./push/register');
    await push.unregisterThisPhone();
    await clearTokens();
    setPendingScope(null);
    setOfflineScope(null);
    await AsyncStorage.multiRemove(['draft:create', 'vsp_workspace_cache']);
    queryClient.clear();
    setWorkspace(null);
    setStatus('signedOut');
    setMessage(decision === 'kept' ? 'Signed out. Unsynced work stays on this device for this account.' : '');
  }, [online]);

  const retry = useCallback(async () => {
    setStatus('booting');
    await boot();
  }, [boot]);

  const refreshWorkspace = useCallback(async () => {
    applyWorkspace(await loadWorkspace());
  }, [applyWorkspace]);

  const value = useMemo<SessionValue>(() => ({
    status,
    workspace,
    online,
    stale,
    money: currencyFromWorkspace(workspace),
    message,
    login,
    logout,
    retry,
    refreshWorkspace
  }), [status, workspace, online, stale, message, login, logout, retry, refreshWorkspace]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('SessionProvider is required');
  return value;
}
