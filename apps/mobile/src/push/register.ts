import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { api, apiBase } from '../api';
import { ensureNotificationChannels } from './channels';
import { readCapabilities } from './capabilities';
import { incomingOfferNative } from './native';

let lastToken = '';
let started = false;

function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return Constants.easConfig?.projectId || extra?.eas?.projectId || process.env.EXPO_PUBLIC_EAS_PROJECT_ID || null;
}

export function pushProjectConfigured(): boolean {
  return Boolean(projectId());
}

async function expoToken(devicePushToken?: Notifications.DevicePushToken): Promise<string | null> {
  const id = projectId();
  if (!id) return null;
  const result = await Notifications.getExpoPushTokenAsync(devicePushToken ? { projectId: id, devicePushToken } : { projectId: id });
  return result.data;
}

export async function registerThisPhone(): Promise<{ status: string; message?: string }> {
  incomingOfferNative.setApiBase(apiBase());
  await ensureNotificationChannels();
  const permission = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true }
  });
  if (!permission.granted) return { status: 'denied', message: 'Notifications are turned off on this phone.' };
  const token = await expoToken();
  if (!token) return { status: 'missing_project', message: 'This build has no Expo project id, so phone notifications cannot be registered.' };

  const registered = await api<{ status: string; verifying?: boolean }>('/push/devices', {
    method: 'POST',
    body: {
      expoPushToken: token,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      deviceName: Constants.deviceName ?? undefined,
      appVersion: Constants.expoConfig?.version,
      capabilities: await readCapabilities()
    }
  });
  lastToken = token;
  return { status: registered.data.status, message: registered.data.verifying ? 'Confirm the notification that just arrived.' : undefined };
}

export async function refreshCapabilities(): Promise<void> {
  if (!lastToken) return;
  await api('/push/devices/current', { method: 'PATCH', body: { capabilities: await readCapabilities() } }).catch(() => undefined);
}

export async function unregisterThisPhone(): Promise<void> {
  lastToken = '';
  await api('/push/devices/current', { method: 'DELETE' }).catch(() => undefined);
}

export function startPushRuntime(onToken: () => void): () => void {
  if (started) return () => undefined;
  started = true;
  const subscription = Notifications.addPushTokenListener(token => {
    void (async () => {
      const next = await expoToken(token);
      if (!next || next === lastToken) return;
      lastToken = next;
      onToken();
    })();
  });
  return () => {
    started = false;
    subscription.remove();
  };
}
