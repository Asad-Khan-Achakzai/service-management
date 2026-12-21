import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { apiList } from '../../src/api';
import { keys } from '../../src/query';
import { type } from '../../src/theme';
import { Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../../src/ui';

export default function TeamRoute() {
  const employees = useQuery({
    queryKey: keys.employees,
    queryFn: async () => (await apiList<{ id: string; name: string; employmentStatus: string; designation?: string | null }>('/employees?limit=20')).items
  });
  const attendance = useQuery({
    queryKey: keys.attendance,
    queryFn: async () => (await apiList<{ id: string; date: string; result: string; employeeId: string }>('/attendance?limit=20')).items
  });

  return (
    <Screen>
      <Header title="Team" />
      {employees.isLoading ? <LoadingState /> : null}
      {employees.error ? <ErrorState message={employees.error instanceof Error ? employees.error.message : 'Could not load team'} onRetry={() => employees.refetch()} /> : null}
      {(employees.data ?? []).length === 0 && !employees.isLoading ? <EmptyState title="No employees found" /> : null}
      {(employees.data ?? []).map(row => (
        <Card key={row.id}>
          <Text style={type.section}>{row.name}</Text>
          <Text style={type.meta}>{row.designation || 'Team member'} · {row.employmentStatus}</Text>
        </Card>
      ))}
      <Text style={type.section}>Attendance</Text>
      {(attendance.data ?? []).map(row => (
        <Card key={row.id}>
          <Text style={type.body}>{row.date} · {row.result}</Text>
        </Card>
      ))}
    </Screen>
  );
}
