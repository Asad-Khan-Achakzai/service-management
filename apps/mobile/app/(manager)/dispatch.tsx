import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api, apiList } from '../../src/api';
import { beginOperation, getPending, sendPending } from '../../src/pending';
import { keys, queryClient } from '../../src/query';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import type { Candidate, ServiceJob } from '../../src/types';
import { Button, Card, EmptyState, ErrorState, Header, ListRow, LoadingState, Screen } from '../../src/ui';

export default function DispatchRoute() {
  const session = useSession();
  const [selected, setSelected] = useState<ServiceJob | null>(null);
  const [error, setError] = useState('');
  const list = useQuery({
    queryKey: keys.services({ status: 'pending_assignment' }),
    queryFn: async () => (await apiList<ServiceJob>('/services?status=pending_assignment&limit=20')).items
  });
  const recs = useQuery({
    queryKey: keys.recommendations(selected?.id ?? ''),
    enabled: Boolean(selected),
    queryFn: async () => {
      const result = await api<Candidate[]>(`/services/${selected!.id}/recommendations`);
      return Array.isArray(result.data) ? result.data : [];
    }
  });

  async function assign(driverId: string) {
    if (!selected) return;
    setError('');
    try {
      const existing = await getPending('assign', selected.id);
      const operation = existing ?? beginOperation({
        kind: 'assign',
        path: `/services/${selected.id}/assign`,
        method: 'POST',
        serviceId: selected.id,
        body: { driverId, version: selected.version }
      });
      await sendPending(operation);
      await queryClient.invalidateQueries({ queryKey: ['services'] });
      router.push(`/service/${selected.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assignment result is not confirmed.');
    }
  }

  return (
    <Screen>
      <Header title="Dispatch" subtitle="Offers wait for driver acceptance." />
      {session.workspace?.policies?.offerTimeoutMinutes != null ? (
        <Text style={type.meta}>Offer timeout for this company: {session.workspace.policies.offerTimeoutMinutes} minutes.</Text>
      ) : null}
      {list.isLoading ? <LoadingState /> : null}
      {list.error ? <ErrorState message={list.error instanceof Error ? list.error.message : 'Could not load dispatch'} onRetry={() => list.refetch()} /> : null}
      {(list.data ?? []).length === 0 && !list.isLoading ? <EmptyState title="No jobs waiting for assignment" /> : null}
      {(list.data ?? []).map(row => (
        <ListRow key={row.id} title={row.title || row.reference} subtitle={row.customer?.name ?? 'No customer'} meta={row.location?.address ?? undefined} onPress={() => setSelected(row)} />
      ))}
      {selected ? (
        <Card>
          <Text style={type.section}>{selected.title || selected.reference}</Text>
          {(recs.data ?? []).map(driver => (
            <Button
              key={driver.id}
              label={driver.eligible ? `Offer ${driver.name || driver.id} · ${driver.explanation || 'Available'}` : `${driver.name || driver.id} · ${driver.excludedReason}`}
              disabled={!session.online || driver.eligible === false}
              onPress={() => assign(driver.id)}
            />
          ))}
        </Card>
      ) : null}
      {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
    </Screen>
  );
}
