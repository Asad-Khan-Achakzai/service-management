import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Image, Text } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { accessToken, api, apiBase } from '../../src/api';
import { useAppBack } from '../../src/navigation/useAppBack';
import { hasPermission } from '../../src/role';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import { Button, EmptyState, ErrorState, Header, LoadingState, Screen, TextField } from '../../src/ui';
import { EmployeeAvatar } from '../../src/EmployeeAvatar';

function formatCompanyTime(value: string | null | undefined, timeZone?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'Asia/Dubai',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(date);
  } catch {
    return '—';
  }
}

function punctualityLabel(value?: string | null) {
  if (value === 'early') return 'Early';
  if (value === 'on_time') return 'On time';
  if (value === 'late') return 'Late';
  if (value === 'exceptional') return 'Exceptional';
  if (value === 'unscheduled') return 'Unscheduled';
  return value || '—';
}

export default function AttendanceDetailRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const { id } = useLocalSearchParams<{ id: string }>();
  const allowed = hasPermission(session.workspace, 'attendance.view');
  const [token, setToken] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [forceError, setForceError] = useState('');
  const canDecide = hasPermission(session.workspace, 'attendance.decide');
  const timeZone = session.workspace?.timezone || session.workspace?.company?.timezone || 'Asia/Dubai';
  const detail = useQuery({
    queryKey: ['attendance-detail', id],
    enabled: allowed && Boolean(id),
    queryFn: async () => (await api<{ employeeName?: string; photoAttachmentId?: string | null; date: string; open?: boolean; punctuality?: string; lifecycle?: string; lateMinutes?: number; earlyMinutes?: number; hoursStatus?: string; timeZone?: string; selfieAttachmentId?: string | null; shiftSnapshot?: { name?: string; graceMinutes?: number; scheduledStartAt?: string } | null; checkInAt?: string; checkOutAt?: string | null }>(`/attendance/${id}`)).data
  });

  useEffect(() => {
    accessToken().then(setToken).catch(() => setToken(null));
  }, []);

  return (
    <BootGate>
      <Screen>
        <Header title="Attendance detail" onBack={goBack} />
        {!allowed ? <EmptyState title="Attendance is not available" /> : null}
        {detail.isLoading ? <LoadingState /> : null}
        {detail.error ? <ErrorState message={detail.error instanceof Error ? detail.error.message : 'Could not load attendance'} onRetry={() => detail.refetch()} /> : null}
        {detail.data ? (
          <>
            <EmployeeAvatar name={detail.data.employeeName} photoAttachmentId={detail.data.photoAttachmentId} />
            <Text style={type.section}>{detail.data.employeeName}</Text>
            <Text style={type.body}>{detail.data.date} · {detail.data.shiftSnapshot?.name || 'No shift snapshot'}</Text>
            <Text style={type.meta}>Arrival {punctualityLabel(detail.data.punctuality)} · {detail.data.lifecycle || '—'}</Text>
            <Text style={type.meta}>{detail.data.punctuality === 'early' ? `${detail.data.earlyMinutes ?? 0} min before scheduled start` : `${detail.data.lateMinutes ?? 0} min after scheduled start`}</Text>
            <Text style={type.meta}>Grace {detail.data.shiftSnapshot?.graceMinutes ?? '—'} · Hours {detail.data.hoursStatus === 'confirmed' ? 'Confirmed' : detail.data.hoursStatus ? 'Unconfirmed' : '—'}</Text>
            <Text style={type.meta}>Checked in {formatCompanyTime(detail.data.checkInAt, detail.data.timeZone || timeZone)} · scheduled start {formatCompanyTime(detail.data.shiftSnapshot?.scheduledStartAt, detail.data.timeZone || timeZone)}</Text>
            <Text style={type.meta}>Checked out {formatCompanyTime(detail.data.checkOutAt, detail.data.timeZone || timeZone)}</Text>
            {detail.data.selfieAttachmentId && token ? (
              <Image source={{ uri: `${apiBase()}/files/${detail.data.selfieAttachmentId}`, headers: { Authorization: `Bearer ${token}` } }} accessibilityLabel="Check-in selfie" style={{ width: '100%', height: 280, borderRadius: 12 }} />
            ) : null}
            {detail.data.open && canDecide ? (
              <>
                <TextField label="Force-close reason" value={reason} onChangeText={setReason} />
                <Button label="Force close" tone="danger" disabled={!reason.trim()} onPress={async () => {
                  setForceError('');
                  try {
                    await api(`/attendance/${id}/force-close`, { method: 'POST', body: { reason } });
                    await detail.refetch();
                  } catch (err) {
                    setForceError(err instanceof Error ? err.message : 'Force close failed');
                  }
                }} />
                {forceError ? <Text style={{ color: '#EA5455' }}>{forceError}</Text> : null}
              </>
            ) : null}
          </>
        ) : null}
      </Screen>
    </BootGate>
  );
}
