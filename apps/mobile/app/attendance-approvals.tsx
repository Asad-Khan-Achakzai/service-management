import { useQuery } from '@tanstack/react-query';
import { Image, Text } from 'react-native';
import { api } from '../src/api';
import { accessToken, apiBase } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { hasPermission } from '../src/role';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { IntakeAttachmentList } from '../src/notes/NotesView';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../src/ui';
import { useEffect, useState } from 'react';

type ExceptionRow = { id: string; employeeName?: string | null; reason: string; status: string; selfieAttachmentId?: string | null };
type LeaveRow = { id: string; employeeName?: string | null; type: string; from: string; to: string; status: string; attachments?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[] };
type CorrectionRow = { id: string; employeeName?: string | null; reason: string; status: string; attachments?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[] };

export default function AttendanceApprovalsRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const canView = hasPermission(session.workspace, 'attendance.view') || hasPermission(session.workspace, 'attendance.decide');
  const canDecide = hasPermission(session.workspace, 'attendance.decide');
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    accessToken().then(setToken).catch(() => setToken(null));
  }, []);
  const exceptions = useQuery({
    queryKey: ['attendance-exceptions'],
    enabled: canView,
    queryFn: async () => (await api<{ exceptional: ExceptionRow[]; corrections: CorrectionRow[] }>('/attendance/exceptions')).data
  });
  const leave = useQuery({
    queryKey: ['leave'],
    enabled: canView,
    queryFn: async () => (await api<LeaveRow[]>('/leave')).data
  });

  async function decideException(id: string, decision: 'approved' | 'rejected') {
    setError('');
    try {
      await api(`/attendance/exceptions/${id}/decide`, { method: 'POST', body: { decision } });
      await exceptions.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  async function decideLeave(id: string, status: 'approved' | 'rejected') {
    setError('');
    try {
      await api(`/leave/${id}`, { method: 'PATCH', body: { status } });
      await leave.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  async function decideCorrection(id: string, decision: 'approved' | 'rejected') {
    setError('');
    try {
      await api(`/attendance/corrections/${id}/decide`, { method: 'POST', body: { decision } });
      await exceptions.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Attendance approvals" onBack={goBack} />
        {!canView ? <EmptyState title="Attendance approvals are not available" /> : null}
        {exceptions.isLoading || leave.isLoading ? <LoadingState /> : null}
        {exceptions.error ? <ErrorState message={exceptions.error instanceof Error ? exceptions.error.message : 'Could not load approvals'} onRetry={() => exceptions.refetch()} /> : null}
        {(exceptions.data?.exceptional ?? []).filter(row => row.status === 'pending').map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.employeeName || 'Employee'} · exceptional check-in</Text>
            <Text style={type.body}>{row.reason}</Text>
            {row.selfieAttachmentId && token ? (
              <Image source={{ uri: `${apiBase()}/files/${row.selfieAttachmentId}`, headers: { Authorization: `Bearer ${token}` } }} accessibilityLabel="Exception selfie" style={{ width: '100%', height: 320, borderRadius: 12 }} />
            ) : null}
            {canDecide ? (
              <>
                <Button label="Approve" onPress={() => decideException(row.id, 'approved')} />
                <Button label="Reject" tone="danger" onPress={() => decideException(row.id, 'rejected')} />
              </>
            ) : null}
          </Card>
        ))}
        {(leave.data ?? []).filter(row => row.status === 'pending').map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.employeeName || 'Employee'} · {row.type}</Text>
            <Text style={type.meta}>{row.from} to {row.to}</Text>
            <IntakeAttachmentList attachments={row.attachments} title="Leave attachments" />
            {canDecide ? (
              <>
                <Button label="Approve" onPress={() => decideLeave(row.id, 'approved')} />
                <Button label="Reject" tone="danger" onPress={() => decideLeave(row.id, 'rejected')} />
              </>
            ) : null}
          </Card>
        ))}
        {(exceptions.data?.corrections ?? []).filter(row => row.status === 'pending').map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.employeeName || 'Employee'} · correction</Text>
            <Text style={type.body}>{row.reason}</Text>
            <IntakeAttachmentList attachments={row.attachments} title="Correction attachments" />
            {canDecide ? (
              <>
                <Button label="Approve" onPress={() => decideCorrection(row.id, 'approved')} />
                <Button label="Reject" tone="danger" onPress={() => decideCorrection(row.id, 'rejected')} />
              </>
            ) : null}
          </Card>
        ))}
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
      </Screen>
    </BootGate>
  );
}
