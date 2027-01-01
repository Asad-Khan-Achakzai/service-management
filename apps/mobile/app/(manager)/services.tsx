import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { View } from 'react-native';
import { apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { keys } from '../../src/query';
import { useSession } from '../../src/session';
import type { ServiceJob } from '../../src/types';
import { Button, Chip, EmptyState, ErrorState, Header, ListRow, LoadingState, Screen, SearchField } from '../../src/ui';

const STATUSES = ['', 'draft', 'pending_assignment', 'assigned', 'in_progress', 'pending_review', 'completed'];

export default function ServicesRoute() {
  const session = useSession();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [rows, setRows] = useState<ServiceJob[]>([]);
  const query = useQuery({
    queryKey: keys.services({ q, status, cursor: cursor ?? '' }),
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '20' });
      if (q.trim()) params.set('q', q.trim());
      if (status) params.set('status', status);
      if (cursor) params.set('cursor', cursor);
      const page = await apiList<ServiceJob>(`/services?${params.toString()}`);
      setRows(current => cursor ? [...current, ...page.items] : page.items);
      return page;
    }
  });

  return (
    <Screen>
      <Header title="Services" />
      {session.workspace?.capabilities.createService ? <Button label="Create service" onPress={() => router.push('/create')} /> : null}
      <SearchField value={q} onChangeText={value => { setCursor(null); setQ(value); }} placeholder="Search title, reference, customer, notes" />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {STATUSES.map(item => (
          <Chip key={item || 'all'} label={item ? item.replaceAll('_', ' ') : 'All'} selected={status === item} onPress={() => { setCursor(null); setStatus(item); }} />
        ))}
      </View>
      {query.isLoading && rows.length === 0 ? <LoadingState /> : null}
      {query.error ? <ErrorState message={query.error instanceof Error ? query.error.message : 'Could not load services'} onRetry={() => query.refetch()} /> : null}
      {rows.length === 0 && !query.isLoading ? <EmptyState title="No services match" body="Try another search or status." /> : null}
      {rows.map(row => (
        <ListRow
          key={row.id}
          title={row.title || row.reference}
          subtitle={`${row.reference} · ${assignmentStateCopy(row.status, null)}`}
          meta={`${row.customer?.name || 'No customer'} · ${row.paymentStatus || 'unpaid'}`}
          onPress={() => router.push(`/service/${row.id}`)}
        />
      ))}
      {query.data?.hasMore ? <Button label="Load more" tone="secondary" onPress={() => setCursor(query.data?.nextCursor ?? null)} /> : null}
    </Screen>
  );
}
