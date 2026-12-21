import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { api, clearTokens, deviceId, hasStoredSession, isAuthError, isNetworkError, onSessionEvent, saveTokens } from './api';
import { clearAllPending } from './pending';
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
    setWorkspace(next);
    setStatus('ready');
    setStale(false);
    setMessage('');
    queryClient.setQueryData(['workspace'], next);
  }, []);

  const boot = useCallback(async () => {
    const stored = await hasStoredSession();
    if (!stored) {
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
        queryClient.clear();
        setWorkspace(null);
        setStatus('signedOut');
        setMessage('Your session is no longer valid. Sign in again.');
        return;
      }
      if (isNetworkError(error)) {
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
      if (connected) boot().catch(() => undefined);
    });
    const stop = onSessionEvent(event => {
      if (event === 'revoked') {
        queryClient.clear();
        setWorkspace(null);
        setStatus('signedOut');
        setMessage('Your session is no longer valid. Sign in again.');
      }
    });
    return () => {
      app.remove();
      net();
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
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* session may already be gone */
    }
    await clearTokens();
    await clearAllPending();
    await AsyncStorage.multiRemove(['draft:create']);
    queryClient.clear();
    setWorkspace(null);
    setStatus('signedOut');
    setMessage('');
  }, []);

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
