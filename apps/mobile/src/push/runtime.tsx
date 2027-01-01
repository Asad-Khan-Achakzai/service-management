import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { mobilePath } from '@vsp/shared';
import { api } from '../api';
import { queryClient } from '../query';
import { useSession } from '../session';
import { isOfferRing, isOfferStop, readPushData } from './payload';
import { refreshCapabilities, registerThisPhone, startPushRuntime, unregisterThisPhone } from './register';
import { incomingOfferNative } from './native';

Notifications.setNotificationHandler({
  handleNotification: async notification => {
    const data = readPushData(notification.request.content.data);
    const offer = isOfferRing(data);
    return {
      shouldShowAlert: !offer,
      shouldPlaySound: !offer,
      shouldSetBadge: true,
      shouldShowBanner: !offer,
      shouldShowList: true
    };
  }
});

async function confirmNonce(path: string, nonce: string | undefined) {
  if (!nonce) return;
  await api(path, { method: 'POST', body: { nonce } }).catch(() => undefined);
}

async function openFromPush(data: ReturnType<typeof readPushData>, action?: string) {
  if (data.kind === 'verify') {
    await confirmNonce('/push/devices/confirm', data.nonce);
    return;
  }
  if (data.kind === 'offer_test' && data.nonce) {
    router.push({ pathname: '/alert-setup', params: { nonce: data.nonce } });
    return;
  }
  if (isOfferRing(data) && data.assignmentId) {
    router.push({ pathname: '/offer/[assignmentId]', params: { assignmentId: data.assignmentId, action: action ?? '' } });
    return;
  }
  if (data.notificationId) {
    await api(`/notifications/${data.notificationId}/read`, { method: 'POST', body: { source: 'push' } }).catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }
  const path = mobilePath(data.destination);
  router.push(path ?? '/notifications');
}

async function refreshBadge() {
  const count = await api<{ unread: number }>('/notifications/unread-count').then(result => result.data.unread).catch(() => 0);
  await Notifications.setBadgeCountAsync(count).catch(() => undefined);
}

export function PushRuntime() {
  const session = useSession();

  useEffect(() => {
    if (session.status !== 'ready') return;
    let stopTokens: () => void = () => undefined;
    void registerThisPhone().catch(() => undefined);
    stopTokens = startPushRuntime(() => {
      void registerThisPhone().catch(() => undefined);
    });

    const received = Notifications.addNotificationReceivedListener(notification => {
      const data = readPushData(notification.request.content.data);
      if (data.kind === 'verify') void confirmNonce('/push/devices/confirm', data.nonce);
      if (isOfferStop(data) && data.assignmentId) incomingOfferNative.stopOffer(data.assignmentId);
      if (isOfferRing(data) && data.assignmentId && data.kind !== 'offer_test') {
        router.push(`/offer/${data.assignmentId}`);
      }
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void refreshBadge();
    });

    const responses = Notifications.addNotificationResponseReceivedListener(response => {
      const data = readPushData(response.notification.request.content.data);
      void openFromPush(data, response.actionIdentifier === 'accept' || response.actionIdentifier === 'reject' ? response.actionIdentifier : undefined);
    });

    void Notifications.getLastNotificationResponseAsync().then(response => {
      if (!response) return;
      const data = readPushData(response.notification.request.content.data);
      void openFromPush(data, response.actionIdentifier === 'accept' || response.actionIdentifier === 'reject' ? response.actionIdentifier : undefined);
    });

    const app = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      void refreshCapabilities();
      void refreshBadge();
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    void refreshBadge();

    return () => {
      stopTokens();
      received.remove();
      responses.remove();
      app.remove();
    };
  }, [session.status]);

  useEffect(() => {
    if (session.status === 'signedOut') void unregisterThisPhone();
  }, [session.status]);

  return null;
}
