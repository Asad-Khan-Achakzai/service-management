import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api, apiList } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { keys } from '../src/query';
import { hasPermission } from '../src/role';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../src/ui';

export default function AttendanceRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const allowed = hasPermission(session.workspace, 'attendance.view');
  const summary = useQuery({
    queryKey: ['attendance-summary'],
    enabled: allowed,
    queryFn: async () => (await api<{ counts: Record<string, number> }>('/attendance/summary')).data
  });
  const attendance = useQuery({
    queryKey: keys.attendance,
    enabled: allowed,
    queryFn: async () => (await apiList<{ id: string; employeeName?: string; date: string; punctuality?: string; lifecycle?: string; lateMinutes?: number; result: string }>('/attendance?limit=50')).items
  });

  return (
    <BootGate>
      <Screen>
        <Header title="Attendance" subtitle="Check-in and check-out stay online" onBack={goBack} />
        {!allowed ? <EmptyState title="Attendance is not available" /> : null}
        {summary.data ? <Text style={type.meta}>Present {summary.data.counts.present ?? 0} · Late {summary.data.counts.late ?? 0} · Unassigned {summary.data.counts.unassigned ?? 0} · Absent {summary.data.counts.absent ?? 0}</Text> : null}
        {attendance.isLoading ? <LoadingState /> : null}
        {attendance.error ? <ErrorState message={attendance.error instanceof Error ? attendance.error.message : 'Could not load attendance'} onRetry={() => attendance.refetch()} /> : null}
        {(attendance.data ?? []).map(row => (
          <Card key={row.id}>
            <Text style={type.body} onPress={() => router.push(`/attendance/${row.id}`)}>{row.employeeName || 'Employee'} · {row.date}</Text>
            <Text style={type.meta}>{row.punctuality === 'early' ? 'Early' : row.punctuality === 'late' ? 'Late' : row.punctuality === 'on_time' ? 'On time' : row.punctuality || row.result} · {row.lifecycle === 'auto_closed' ? 'Auto-closed' : row.lifecycle === 'force_closed' ? 'Force-closed' : row.lifecycle === 'missing_checkout' ? 'Missing check-out' : row.lifecycle || ''} · minutes after scheduled start {row.lateMinutes ?? 0}</Text>
          </Card>
        ))}
      </Screen>
    </BootGate>
  );
}
