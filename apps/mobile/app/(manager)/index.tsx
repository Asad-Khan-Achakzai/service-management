import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { api, apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { keys } from '../../src/query';
import { AttendanceCard } from '../../src/screens/AttendanceCard';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, Card, EmptyState, ErrorState, Header, ListRow, LoadingState, OfflineBanner, Screen } from '../../src/ui';

type Dashboard = {
  servicesByStatus?: Record<string, number>;
  dispatchableDrivers?: number;
  expensesAwaitingApproval?: number;
};

export default function ManagerHome() {
  const session = useSession();
  const dashboard = useQuery({
    queryKey: keys.dashboard,
    enabled: Boolean(session.workspace?.capabilities.createService || session.workspace?.capabilities.assign),
    queryFn: async () => (await api<Dashboard>('/dashboard')).data
  });
  const review = useQuery({
    queryKey: keys.services({ status: 'pending_review' }),
    enabled: Boolean(session.workspace?.capabilities.review),
    queryFn: async () => (await apiList<ServiceJob>('/services?status=pending_review&limit=10')).items
  });
  const counts = dashboard.data?.servicesByStatus ?? {};

  return (
    <Screen>
      <OfflineBanner visible={!session.online} stale={session.stale} />
      <Header title="Operations" subtitle={session.workspace?.user.name} />
      {dashboard.isLoading ? <LoadingState /> : null}
      {dashboard.error ? <ErrorState message={dashboard.error instanceof Error ? dashboard.error.message : 'Dashboard failed'} onRetry={() => dashboard.refetch()} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <CountCard label="Awaiting assignment" value={counts.pending_assignment ?? 0} />
        <CountCard label="In progress" value={(counts.accepted ?? 0) + (counts.en_route ?? 0) + (counts.arrived ?? 0) + (counts.in_progress ?? 0)} />
        <CountCard label="Awaiting review" value={counts.pending_review ?? 0} />
        <CountCard label="Dispatchable drivers" value={dashboard.data?.dispatchableDrivers ?? 0} />
      </View>
      {session.workspace?.capabilities.createService ? <Button label="Create service" onPress={() => router.push('/create')} /> : null}
      <AttendanceCard />
      {session.workspace?.capabilities.review ? (
        <>
          <Text style={type.section}>Review queue</Text>
          {(review.data ?? []).length === 0 ? <EmptyState title="No jobs waiting for review" /> : null}
          {(review.data ?? []).map(row => (
            <ListRow key={row.id} title={row.reference} subtitle={assignmentStateCopy(row.status, null)} meta={row.customer?.name ?? undefined} onPress={() => router.push(`/service/${row.id}`)} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function CountCard({ label, value }: { label: string; value: number }) {
  return (
    <Card style={{ width: '48%' }}>
      <Text style={type.meta}>{label}</Text>
      <Text style={type.title}>{value}</Text>
    </Card>
  );
}
