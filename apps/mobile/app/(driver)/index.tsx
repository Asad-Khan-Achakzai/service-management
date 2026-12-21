import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { keys } from '../../src/query';
import { AttendanceCard } from '../../src/screens/AttendanceCard';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, EmptyState, Header, ListRow, LoadingState, OfflineBanner, Screen } from '../../src/ui';

export default function DriverHome() {
  const session = useSession();
  const jobs = useQuery({
    queryKey: keys.driverJobs(true),
    queryFn: async () => (await apiList<ServiceJob>('/driver/services?active=1&limit=20')).items
  });
  const current = jobs.data?.[0];

  return (
    <Screen>
      <OfflineBanner visible={!session.online} stale={session.stale} />
      <Header title="Field" subtitle={session.workspace?.user.name} />
      <AttendanceCard />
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
      <Button label="All jobs" tone="secondary" onPress={() => router.push('/(driver)/jobs')} />
    </Screen>
  );
}
