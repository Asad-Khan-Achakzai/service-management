import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api, apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { cachedFetchList } from '../../src/offline/cache';
import { listOpenOps } from '../../src/offline/outbox';
import { keys } from '../../src/query';
import { AttendanceCard } from '../../src/screens/AttendanceCard';
import { TrackingBanner } from '../../src/screens/TrackingBanner';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, EmptyState, Header, ListRow, LoadingState, MoneyText, OfflineBanner, Screen, SyncBadge } from '../../src/ui';
import { useEffect, useState } from 'react';

export default function DriverHome() {
  const session = useSession();
  const [pending, setPending] = useState(0);
  const [now, setNow] = useState(Date.now());
  const jobs = useQuery({
    queryKey: keys.driverJobs(true),
    queryFn: async () => cachedFetchList('driverJobs', async () => (await apiList<ServiceJob>('/driver/services?active=1&limit=20')).items)
  });
  const account = useQuery({
    queryKey: keys.driverAccount,
    queryFn: async () => (await api<{ companyOwesMinor: number; driverOwesMinor: number; netMinor: number }>('/driver/account')).data
  });
  const current = jobs.data?.[0];
  const offers = useQuery({
    queryKey: ['driver-offers'],
    enabled: session.online,
    refetchInterval: 15_000,
    queryFn: async () => (await api<{ offers: { id: string; expiresAt: string; serverTime: string; service: { reference: string } }[] }>('/driver/offers/current')).data
  });
  const offer = offers.data?.offers?.[0];
  const remaining = offer ? Math.max(0, Math.floor((new Date(offer.expiresAt).getTime() - now) / 1000)) : null;

  useEffect(() => {
    listOpenOps().then(rows => setPending(rows.length)).catch(() => undefined);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [jobs.dataUpdatedAt, session.online]);

  return (
    <Screen>
      <OfflineBanner visible={!session.online} stale={session.stale} />
      <Header title="Field" subtitle={session.workspace?.user.name} />
      {pending > 0 ? <SyncBadge state="waiting" /> : <SyncBadge state="confirmed" />}
      {pending > 0 ? <Text style={type.meta}>{pending} operation(s) waiting for server confirmation.</Text> : null}
      <AttendanceCard />
      <TrackingBanner />
      {offer ? (
        <ListRow
          title={`New offer · ${offer.service.reference}`}
          subtitle={remaining != null ? `Expires in ${remaining}s. Offer response stays online.` : 'Open the offer to accept or reject.'}
          onPress={() => router.push(`/offer/${offer.id}`)}
        />
      ) : null}
      <ListRow title="Alert setup" subtitle="Confirm this phone can show and play incoming service alerts." onPress={() => router.push('/alert-setup')} />
      <Text style={type.section}>Current work</Text>
      {jobs.isLoading ? <LoadingState /> : null}
      {!current && !jobs.isLoading ? <EmptyState title="No active jobs" body="New offers appear here after dispatch." /> : null}
      {current ? (
        <ListRow
          title={current.reference}
          subtitle={assignmentStateCopy(current.status, null)}
          meta={current.customer?.name ?? undefined}
          onPress={() => router.push(`/job/${current.id}`)}
        />
      ) : null}
      {account.data ? (
        <>
          <MoneyText label="Company owes" minor={account.data.companyOwesMinor} money={session.money} />
          <MoneyText label="You owe" minor={account.data.driverOwesMinor} money={session.money} />
        </>
      ) : null}
      <Button label="All jobs" tone="secondary" onPress={() => router.push('/(driver)/jobs')} />
      <Button label="History" tone="secondary" onPress={() => router.push('/history')} />
    </Screen>
  );
}
