import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { keys } from '../../src/query';
import type { ServiceJob } from '../../src/types';
import { EmptyState, ErrorState, Header, ListRow, LoadingState, Screen } from '../../src/ui';

export default function DriverJobsRoute() {
  const jobs = useQuery({
    queryKey: keys.driverJobs(true),
    queryFn: async () => (await apiList<ServiceJob>('/driver/services?active=1&limit=20')).items
  });

  return (
    <Screen>
      <Header title="Jobs" subtitle="Offers and active work" />
      {jobs.isLoading ? <LoadingState /> : null}
      {jobs.error ? <ErrorState message={jobs.error instanceof Error ? jobs.error.message : 'Could not load jobs'} onRetry={() => jobs.refetch()} /> : null}
      {(jobs.data ?? []).length === 0 && !jobs.isLoading ? <EmptyState title="No active jobs" /> : null}
      {(jobs.data ?? []).map(row => (
        <ListRow
          key={row.id}
          title={row.reference}
          subtitle={assignmentStateCopy(row.status, null)}
          meta={row.customer?.name ?? undefined}
          onPress={() => router.push(`/job/${row.id}`)}
        />
      ))}
    </Screen>
  );
}
