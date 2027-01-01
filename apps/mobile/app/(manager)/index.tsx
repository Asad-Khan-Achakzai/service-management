import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { api, apiList } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { cachedFetch, cachedFetchList } from '../../src/offline/cache';
import { hasPermission, identityLabel, isOwnerIdentity } from '../../src/role';
import { keys } from '../../src/query';
import { AttendanceCard } from '../../src/screens/AttendanceCard';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, Card, Chart, EmptyState, ErrorState, Header, ListRow, OfflineBanner, Screen, SkeletonList, StatCard } from '../../src/ui';

type Dashboard = {
  servicesByStatus?: Record<string, number>;
  dispatchableDrivers?: number;
  expensesAwaitingApproval?: number;
  driverBalances?: { companyOwesMinor: number; driverOwesMinor: number };
};

type PresenceRow = { driverId: string; name?: string; status: string; live: boolean };
type AttendanceRow = { id: string; date: string; result: string };
type ApprovalRow = { id: string; type: string; status: string };
type ExpenseRow = { id: string; status: string };

export default function ManagerHome() {
  const session = useSession();
  const workspace = session.workspace;
  const owner = isOwnerIdentity(workspace);
  const dashboard = useQuery({
    queryKey: keys.dashboard,
    enabled: Boolean(workspace?.capabilities.createService || workspace?.capabilities.assign || hasPermission(workspace, 'finance.reports.view')),
    queryFn: async () => cachedFetch('dashboard', 'today', async () => (await api<Dashboard>('/dashboard')).data)
  });
  const review = useQuery({
    queryKey: keys.services({ status: 'pending_review' }),
    enabled: Boolean(workspace?.capabilities.review),
    queryFn: async () => cachedFetchList('reviewQueue', async () => (await apiList<ServiceJob>('/services?status=pending_review&limit=10')).items)
  });
  const presence = useQuery({
    queryKey: keys.presence,
    enabled: hasPermission(workspace, 'tracking.view'),
    refetchInterval: 45_000,
    queryFn: async () => cachedFetchList('presence', async () => (await api<PresenceRow[]>('/presence')).data)
  });
  const attendance = useQuery({
    queryKey: ['attendance-summary'],
    enabled: hasPermission(workspace, 'attendance.view'),
    queryFn: async () => (await api<{ counts: Record<string, number> }>('/attendance/summary')).data
  });
  const expenses = useQuery({
    queryKey: keys.expenses,
    enabled: hasPermission(workspace, 'expenses.create'),
    queryFn: async () => (await api<ExpenseRow[]>('/expenses')).data
  });
  const approvals = useQuery({
    queryKey: keys.approvals,
    enabled: Boolean(workspace?.surfaces.includes('operations')),
    queryFn: async () => (await api<ApprovalRow[]>('/approvals?status=pending')).data
  });
  const counts = dashboard.data?.servicesByStatus ?? {};
  const chartValues = [
    counts.pending_assignment ?? 0,
    (counts.accepted ?? 0) + (counts.en_route ?? 0) + (counts.arrived ?? 0) + (counts.in_progress ?? 0),
    counts.pending_review ?? 0,
    counts.completed ?? 0
  ];
  const late = attendance.data?.counts.late ?? 0;
  const openAttendance = attendance.data?.counts.present ?? 0;

  return (
    <Screen>
      <OfflineBanner visible={!session.online} stale={session.stale} />
      <Header title={owner ? 'Owner' : 'Operations'} subtitle={`${workspace?.user.name ?? ''} · ${identityLabel(workspace)}`} />
      {dashboard.isLoading ? <SkeletonList rows={4} /> : null}
      {dashboard.error ? <ErrorState message={dashboard.error instanceof Error ? dashboard.error.message : 'Dashboard failed'} onRetry={() => dashboard.refetch()} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <StatCard label="Awaiting assignment" value={counts.pending_assignment ?? 0} />
        <StatCard label="In progress" value={(counts.accepted ?? 0) + (counts.en_route ?? 0) + (counts.arrived ?? 0) + (counts.in_progress ?? 0)} />
        <StatCard label="Awaiting review" value={counts.pending_review ?? 0} />
        <StatCard label="Dispatchable drivers" value={dashboard.data?.dispatchableDrivers ?? 0} />
      </View>
      <Card>
        <Text style={type.section}>Today summary</Text>
        <Chart values={chartValues} />
      </Card>
      {hasPermission(workspace, 'finance.reports.view') && dashboard.data?.driverBalances ? (
        <Card>
          <Text style={type.section}>Finance overview</Text>
          <Text style={type.body}>Company owes {dashboard.data.driverBalances.companyOwesMinor}</Text>
          <Text style={type.body}>Drivers owe {dashboard.data.driverBalances.driverOwesMinor}</Text>
          <Button label="Finance overview" tone="secondary" onPress={() => router.push('/finance')} />
        </Card>
      ) : null}
      {hasPermission(workspace, 'tracking.view') ? (
        <Card>
          <Text style={type.section}>Workforce</Text>
          <Text style={type.meta}>{(presence.data ?? []).filter(row => row.live).length} live · {(presence.data ?? []).length} drivers</Text>
          <Button label="Open live map" onPress={() => router.push('/(manager)/map')} />
        </Card>
      ) : null}
      {hasPermission(workspace, 'attendance.view') ? (
        <Card>
          <Text style={type.section}>Attendance snapshot</Text>
          <Text style={type.meta}>{openAttendance} present · {late} late · {attendance.data?.counts.unassigned ?? 0} unassigned · {attendance.data?.counts.absent ?? 0} absent</Text>
          <Button label="Attendance list" tone="secondary" onPress={() => router.push('/attendance')} />
        </Card>
      ) : null}
      {hasPermission(workspace, 'expenses.create') ? (
        <Card>
          <Text style={type.section}>Expenses</Text>
          <Text style={type.meta}>{(expenses.data ?? []).filter(row => row.status === 'submitted').length} awaiting approval</Text>
          <Button label="Open expenses" tone="secondary" onPress={() => router.push('/expenses')} />
        </Card>
      ) : null}
      {workspace?.surfaces.includes('operations') ? (
        <Card>
          <Text style={type.section}>Approvals</Text>
          <Text style={type.meta}>{(approvals.data ?? []).length} pending</Text>
          <Button label="Open approvals" tone="secondary" onPress={() => router.push('/approvals')} />
        </Card>
      ) : null}
      {(dashboard.data?.expensesAwaitingApproval ?? 0) > 0 || (counts.pending_review ?? 0) > 0 ? (
        <Card>
          <Text style={type.section}>Alerts</Text>
          {(counts.pending_review ?? 0) > 0 ? <Text style={type.meta}>{counts.pending_review} jobs waiting for review</Text> : null}
          {(dashboard.data?.expensesAwaitingApproval ?? 0) > 0 ? <Text style={type.meta}>{dashboard.data?.expensesAwaitingApproval} expenses waiting for approval</Text> : null}
        </Card>
      ) : null}
      {workspace?.capabilities.createService ? <Button label="Create service" onPress={() => router.push('/create')} /> : null}
      <AttendanceCard />
      {workspace?.capabilities.review ? (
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
