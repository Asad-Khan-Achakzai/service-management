import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { PushCapabilities } from '@vsp/shared';
import { CHANNEL } from './channels';
import { incomingOfferNative } from './native';

export async function readCapabilities(): Promise<PushCapabilities> {
  const permission = await Notifications.getPermissionsAsync();
  const notifications = permission.granted ? 'granted' : permission.status === 'undetermined' ? 'undetermined' : 'denied';
  if (Platform.OS === 'android') {
    const channel = await Notifications.getNotificationChannelAsync(CHANNEL.incoming);
    const incomingChannel = !channel
      ? 'unknown'
      : channel.importance === Notifications.AndroidImportance.NONE
        ? 'blocked'
        : channel.sound
          ? 'ok'
          : 'silent';
    const fullScreen = Platform.Version >= 34 ? (incomingOfferNative.canUseFullScreenIntent() ? 'granted' : 'denied') : 'not_applicable';
    return { notifications, incomingChannel, fullScreen, timeSensitive: 'not_applicable' };
  }

  const ios = permission.ios;
  const incomingChannel = ios?.allowsAlert === false ? 'blocked' : ios?.allowsSound === false ? 'silent' : permission.granted ? 'ok' : 'unknown';
  const timeSensitive =
    ios?.allowsDisplayInNotificationCenter === false
      ? 'unknown'
      : ios && 'allowsTimeSensitive' in ios
        ? (ios as { allowsTimeSensitive?: boolean }).allowsTimeSensitive
          ? 'enabled'
          : 'disabled'
        : 'unknown';
  return { notifications, incomingChannel, fullScreen: 'not_applicable', timeSensitive };
}
