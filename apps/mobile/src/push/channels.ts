import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';

export const CHANNEL = { work: 'vsp-work', general: 'vsp-general', incoming: 'vsp-incoming-service-v1' } as const;
export const OFFER_CATEGORY = 'vsp-offer';
export const OFFER_SOUND = 'incoming_service.wav';

export async function ensureNotificationChannels(): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL.work, {
      name: 'Work',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE
    });
    await Notifications.setNotificationChannelAsync(CHANNEL.general, {
      name: 'General',
      importance: Notifications.AndroidImportance.DEFAULT,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE
    });
    // Android fixes channel sound when the channel is first created. A changed sound needs a new id.
    await Notifications.setNotificationChannelAsync(CHANNEL.incoming, {
      name: 'Incoming service',
      importance: Notifications.AndroidImportance.MAX,
      sound: OFFER_SOUND,
      vibrationPattern: [0, 400, 200, 400],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      bypassDnd: false,
      audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE, contentType: Notifications.AndroidAudioContentType.SONIFICATION }
    });
  }

  await Notifications.setNotificationCategoryAsync(OFFER_CATEGORY, [
    { identifier: 'accept', buttonTitle: 'Accept', options: { opensAppToForeground: true } },
    { identifier: 'reject', buttonTitle: 'Reject', options: { opensAppToForeground: true } }
  ]);
}
