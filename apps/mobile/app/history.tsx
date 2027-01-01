import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { apiList } from '../src/api';
import { assignmentStateCopy } from '../src/copy.js';
import { keys } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import type { ServiceJob } from '../src/types';
import { useAppBack } from '../src/navigation/useAppBack';
import { Button, EmptyState, ErrorState, Header, ListRow, LoadingState, Screen } from '../src/ui';

const HISTORY_STATUSES = new Set(['completed', 'pending_review', 'cancelled']);

async function loadHistoryPage(cursor: string | null): Promise<{ rows: ServiceJob[]; nextCursor: string | null; hasMore: boolean }> {
  const rows: ServiceJob[] = [];
  let next = cursor;
  let hasMore = true;
  while (hasMore && rows.length < 20) {
    const params = new URLSearchParams({ limit: '20' });
    if (next) params.set('cursor', next);
    const page = await apiList<ServiceJob>(`/driver/services?${params.toString()}`);
    rows.push(...page.items.filter(row => HISTORY_STATUSES.has(row.status)));
    next = page.nextCursor;
    hasMore = page.hasMore;
    if (!page.hasMore) break;
  }
  return { rows, nextCursor: next, hasMore };
}

export default function HistoryRoute() {
  const goBack = useAppBack();
  const [cursor, setCursor] = useState<string | null>(null);
  const [rows, setRows] = useState<ServiceJob[]>([]);
  const history = useQuery({
    queryKey: [...keys.driverJobs(false), 'history', cursor ?? ''],
    queryFn: async () => {
      const page = await loadHistoryPage(cursor);
      setRows(current => cursor ? [...current, ...page.rows] : page.rows);
      return page;
    }
  });

  return (
    <BootGate>
      <Screen>
        <Header title="History" subtitle="Completed and closed jobs still assigned to you" onBack={goBack} />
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
