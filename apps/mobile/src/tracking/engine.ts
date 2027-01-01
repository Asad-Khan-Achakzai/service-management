import { AppState, type AppStateStatus } from 'react-native';
import * as Location from 'expo-location';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { api } from '../api';
import { enqueueLocationPoint } from './outbox';
import { flushLocationOutbox } from './sync';

type TaskManagerModule = typeof import('expo-task-manager');

function loadTaskManager(): TaskManagerModule | null {
  if (!requireOptionalNativeModule('ExpoTaskManager')) return null;
  try {
    return require('expo-task-manager') as TaskManagerModule;
  } catch {
    return null;
  }
}

const TaskManager = loadTaskManager();

export const LOCATION_TASK = 'vsp-service-location';
export const FLUSH_TASK = 'vsp-location-flush';

export type TrackingHealth =
  | 'off'
  | 'sharing'
  | 'foreground_only'
  | 'permission_denied'
  | 'background_denied'
  | 'gps_disabled'
  | 'queue_pending'
  | 'auth_required';

type TrackingSnapshot = {
  trackingMode: 'off' | 'service';
  trackingSessionId: string | null;
  sampling: { timeIntervalMs?: number; distanceIntervalM?: number; accuracy?: string; uploadMinGapMs?: number } | null;
};

let watch: Location.LocationSubscription | null = null;
let currentSessionId: string | null = null;
let currentSampling: TrackingSnapshot['sampling'] = null;
let lastHealth: TrackingHealth = 'off';
let lastPersistedAt = 0;
let lastPersistedTimestamp = 0;
let started = false;

export function trackingHealth(): TrackingHealth {
  return lastHealth;
}

async function persistFix(location: Location.LocationObject, health?: string | null): Promise<void> {
  if (location.timestamp && location.timestamp === lastPersistedTimestamp) return;
  const minGap = currentSampling?.uploadMinGapMs ?? 8_000;
  if (lastPersistedAt && Date.now() - lastPersistedAt < minGap) return;
  const point = {
    lat: location.coords.latitude,
    lng: location.coords.longitude,
    accuracy: location.coords.accuracy,
    heading: location.coords.heading,
    speed: location.coords.speed,
    recordedAt: new Date(location.timestamp).toISOString(),
    trackingSessionId: currentSessionId,
    source: 'gps',
    deviceHealth: health ?? lastHealth
  };
  let stored = await enqueueLocationPoint(point);
  if (!stored) {
    await new Promise(resolve => setTimeout(resolve, 400));
    stored = await enqueueLocationPoint(point);
  }
  if (!stored) return;
  lastPersistedAt = Date.now();
  lastPersistedTimestamp = location.timestamp;
  await flushLocationOutbox().catch(() => undefined);
}

if (TaskManager && !TaskManager.isTaskDefined(LOCATION_TASK)) {
  TaskManager.defineTask(LOCATION_TASK, async ({ data, error }) => {
    if (error) {
      lastHealth = 'gps_disabled';
      return;
    }
    const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations ?? [];
    for (const location of locations) {
      await persistFix(location);
    }
  });
}

async function permissionHealth(): Promise<TrackingHealth | null> {
  const services = await Location.hasServicesEnabledAsync();
  if (!services) return 'gps_disabled';
  const foreground = await Location.getForegroundPermissionsAsync();
  if (foreground.status !== 'granted') return 'permission_denied';
  if (!TaskManager) return 'background_denied';
  const background = await Location.getBackgroundPermissionsAsync();
  if (background.status !== 'granted') return 'background_denied';
  return null;
}

async function stopWatchers(): Promise<void> {
  if (watch) {
    watch.remove();
    watch = null;
  }
  const running = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
  if (running) await Location.stopLocationUpdatesAsync(LOCATION_TASK).catch(() => undefined);
}

async function startForegroundWatch(): Promise<void> {
  if (watch) return;
  const health = lastHealth === 'sharing' ? 'sharing' : 'foreground_only';
  try {
    const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    await persistFix(current, health);
  } catch {
    /* The watch below still collects later fixes. */
  }
  watch = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: 15_000, distanceInterval: 20 },
    location => {
      persistFix(location, health).catch(() => undefined);
    }
  );
}

async function startBackgroundUpdates(sampling: TrackingSnapshot['sampling']): Promise<boolean> {
  if (!TaskManager) return false;
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: sampling?.accuracy === 'high' ? Location.Accuracy.High : Location.Accuracy.Balanced,
      timeInterval: sampling?.timeIntervalMs ?? 15_000,
      distanceInterval: sampling?.distanceIntervalM ?? 20,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'VSP service tracking',
        notificationBody: 'Sharing location for the active service.',
        notificationColor: '#7367F0'
      }
    });
    return true;
  } catch {
    return false;
  }
}

export async function stopTracking(options: { flush?: boolean } = {}): Promise<void> {
  await stopWatchers();
  currentSessionId = null;
  currentSampling = null;
  lastPersistedAt = 0;
  lastPersistedTimestamp = 0;
  lastHealth = 'off';
  if (options.flush !== false) await flushLocationOutbox().catch(() => undefined);
}

export async function startTracking(state: TrackingSnapshot): Promise<TrackingHealth> {
  currentSessionId = state.trackingSessionId;
  currentSampling = state.sampling;
  const blocked = await permissionHealth();
  if (blocked === 'gps_disabled' || blocked === 'permission_denied') {
    lastHealth = blocked;
    await stopWatchers();
    return lastHealth;
  }

  const foreground = await Location.requestForegroundPermissionsAsync();
  if (foreground.status !== 'granted') {
    lastHealth = 'permission_denied';
    return lastHealth;
  }

  const background = TaskManager ? await Location.requestBackgroundPermissionsAsync() : { status: 'denied' as const };
  if (background.status === 'granted') {
    const startedBackground = await startBackgroundUpdates(state.sampling);
    if (startedBackground) {
      lastHealth = 'sharing';
      return lastHealth;
    }
  }

  lastHealth = 'foreground_only';
  if (AppState.currentState === 'active') await startForegroundWatch();
  return lastHealth;
}

export async function reconcileTracking(): Promise<TrackingHealth> {
  try {
    const state = (await api<TrackingSnapshot>('/driver/tracking-state')).data;
    if (state.trackingMode !== 'service') {
      await stopTracking({ flush: true });
      return 'off';
    }
    return startTracking(state);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 401) {
      lastHealth = 'auth_required';
      await stopTracking({ flush: false });
      return lastHealth;
    }
    await flushLocationOutbox().catch(() => undefined);
    return lastHealth;
  }
}

export async function ensureTrackingRuntime(): Promise<void> {
  if (started) return;
  started = true;
  AppState.addEventListener('change', (next: AppStateStatus) => {
    if (next === 'active') {
      reconcileTracking().catch(() => undefined);
    } else if (lastHealth === 'foreground_only') {
      stopWatchers().catch(() => undefined);
    }
  });
}
