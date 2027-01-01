import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { router, usePathname } from 'expo-router';
import { api } from '../api';
import { useSession } from '../session';
import type { DriverOffer } from './respond';

export function OfferWatcher() {
  const session = useSession();
  const pathname = usePathname();
  const opened = useRef('');
  const driver = Boolean(session.workspace?.hasDriverProfile);
  const offers = useQuery({
    queryKey: ['driver-offers'],
    enabled: session.status === 'ready' && driver && session.online,
    refetchInterval: 15_000,
    queryFn: async () => (await api<{ serverTime: string; offers: DriverOffer[] }>('/driver/offers/current')).data
  });

  useEffect(() => {
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') void offers.refetch();
    });
    return () => app.remove();
  }, [offers]);

  useEffect(() => {
    const next = offers.data?.offers?.[0];
    if (!next || pathname.startsWith('/offer/') || opened.current === next.id) return;
    opened.current = next.id;
    router.push(`/offer/${next.id}`);
  }, [offers.dataUpdatedAt, pathname]);

  return null;
}
