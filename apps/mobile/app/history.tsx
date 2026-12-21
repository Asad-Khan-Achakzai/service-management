import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { apiList } from '../src/api';
import { assignmentStateCopy } from '../src/copy.js';
import { keys } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import type { ServiceJob } from '../src/types';
import { Button, EmptyState, ErrorState, Header, ListRow, LoadingState, Screen } from '../src/ui';

export default function HistoryRoute() {
  const [cursor, setCursor] = useState<string | null>(null);
  const [rows, setRows] = useState<ServiceJob[]>([]);
  const history = useQuery({
    queryKey: [...keys.driverJobs(false), cursor ?? ''],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '20' });
      if (cursor) params.set('cursor', cursor);
      const page = await apiList<ServiceJob>(`/driver/services?${params.toString()}`);
      const completed = page.items.filter(row => row.status === 'completed' || row.status === 'pending_review' || row.status === 'cancelled');
      setRows(current => cursor ? [...current, ...completed] : completed);
      return page;
    }
  });

  return (
    <BootGate>
      <Screen>
        <Header title="History" subtitle="Completed and closed jobs still assigned to you" onBack={() => router.back()} />
        {history.isLoading && rows.length === 0 ? <LoadingState /> : null}
        {history.error ? <ErrorState message={history.error instanceof Error ? history.error.message : 'Could not load history'} onRetry={() => history.refetch()} /> : null}
        {rows.length === 0 && !history.isLoading ? <EmptyState title="No completed jobs" body="History uses GET /driver/services without the active filter." /> : null}
        {rows.map(row => (
          <ListRow
            key={row.id}
            title={row.reference}
            subtitle={assignmentStateCopy(row.status, null)}
            meta={row.customer?.name ?? undefined}
            onPress={() => router.push(`/job/${row.id}`)}
          />
        ))}
        {history.data?.hasMore ? <Button label="Load more" tone="secondary" onPress={() => setCursor(history.data?.nextCursor ?? null)} /> : null}
      </Screen>
    </BootGate>
  );
}
