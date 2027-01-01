import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { apiList } from '../../src/api';
import { keys } from '../../src/query';
import { type } from '../../src/theme';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../../src/ui';
import { router } from 'expo-router';
import { hasPermission } from '../../src/role';
import { useSession } from '../../src/session';
import { EmployeeAvatar, EmployeePhotoEditor } from '../../src/EmployeeAvatar';
import { View } from 'react-native';

export default function TeamRoute() {
  const session = useSession();
  const employees = useQuery({
    queryKey: keys.employees,
    queryFn: async () => (await apiList<{ id: string; name: string; employmentStatus: string; designation?: string | null; photoAttachmentId?: string | null }>('/employees?limit=20')).items
  });
  const canViewAttendance = hasPermission(session.workspace, 'attendance.view');
  const attendance = useQuery({
    queryKey: keys.attendance,
    enabled: canViewAttendance,
    queryFn: async () => (await apiList<{ id: string; date: string; result: string; employeeId: string; employeeName?: string; punctuality?: string; lateMinutes?: number }>('/attendance?limit=20')).items
  });

  return (
    <Screen>
      <Header title="Team" />
      {canViewAttendance ? <Button label="Attendance list" tone="secondary" onPress={() => router.push('/attendance')} /> : null}
      {hasPermission(session.workspace, 'tracking.view') ? <Button label="Live map" tone="secondary" onPress={() => router.push('/map')} /> : null}
      {employees.isLoading ? <LoadingState /> : null}
      {employees.error ? <ErrorState message={employees.error instanceof Error ? employees.error.message : 'Could not load team'} onRetry={() => employees.refetch()} /> : null}
      {(employees.data ?? []).length === 0 && !employees.isLoading ? <EmptyState title="No employees found" /> : null}
      {(employees.data ?? []).map(row => (
        <Card key={row.id}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} />
            <View>
              <Text style={type.section}>{row.name}</Text>
              <Text style={type.meta}>{row.designation || 'Team member'} · {row.employmentStatus}</Text>
            </View>
          </View>
          {hasPermission(session.workspace, 'employees.manage') ? (
            <EmployeePhotoEditor employeeId={row.id} name={row.name} photoAttachmentId={row.photoAttachmentId} canEdit onChanged={() => employees.refetch()} />
          ) : null}
        </Card>
      ))}
      {canViewAttendance ? <Text style={type.section}>Attendance</Text> : null}
      {canViewAttendance ? (attendance.data ?? []).map(row => (
        <Card key={row.id}>
          <Text style={type.body}>{row.employeeName || row.employeeId} · {row.date} · {row.punctuality || row.result}</Text>
          <Text style={type.meta}>Minutes after scheduled start {row.lateMinutes ?? 0}</Text>
        </Card>
      )) : null}
    </Screen>
  );
}
