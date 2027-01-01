import { useEffect, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, usePathname } from 'expo-router';
import { api } from '../api';
import { useSession } from '../session';

const LATER_KEY = 'vsp_alert_setup_later';

export async function postponeAlertSetup(): Promise<void> {
  await AsyncStorage.setItem(LATER_KEY, '1');
}

export async function alertSetupPostponed(): Promise<boolean> {
  return (await AsyncStorage.getItem(LATER_KEY)) === '1';
}

/** Drivers who have not confirmed a test alert are sent to setup once per install, unless they postponed. */
export function AlertSetupPrompt() {
  const session = useSession();
  const pathname = usePathname();
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current || session.status !== 'ready' || !session.workspace?.hasDriverProfile || !session.online) return;
    if (pathname.startsWith('/alert-setup') || pathname.startsWith('/offer/') || pathname.startsWith('/(auth)')) return;
    asked.current = true;
    void (async () => {
      if (await alertSetupPostponed()) return;
      const device = await api<{ testConfirmedAt?: string | null } | null>('/push/devices/current').then(result => result.data).catch(() => null);
      if (device?.testConfirmedAt) return;
      router.push('/alert-setup');
    })();
  }, [pathname, session.online, session.status, session.workspace?.hasDriverProfile]);

  return null;
}
