import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import { api } from '../../src/api';
import { useAppBack } from '../../src/navigation/useAppBack';
import { keys } from '../../src/query';
import { hasPermission } from '../../src/role';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import { Card, ErrorState, Header, LoadingState, MoneyText, Screen } from '../../src/ui';
import { EmployeeAvatar, EmployeePhotoEditor } from '../../src/EmployeeAvatar';

type PresenceRow = {
  driverId: string;
  name?: string;
  photoAttachmentId?: string | null;
  status: string;
  live: boolean;
  workState?: string;
  freshness?: string;
  interrupted?: boolean;
  deviceHealth?: string | null;
  serverHealth?: string | null;
  activeServices?: { id: string; reference?: string; status?: string }[];
  location: { lng: number; lat: number; accuracy?: number | null; recordedAt?: string | null } | null;
  lastHeartbeatAt?: string | null;
};

export default function DriverDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession();
  const goBack = useAppBack();
  const presence = useQuery({
    queryKey: keys.presence,
    enabled: hasPermission(session.workspace, 'tracking.view'),
    queryFn: async () => (await api<PresenceRow[]>('/presence')).data
  });
  const account = useQuery({
    queryKey: ['driverAccount', id],
    enabled: hasPermission(session.workspace, 'finance.settlements.view'),
    queryFn: async () => (await api<{ companyOwesMinor: number; driverOwesMinor: number; netMinor: number }>(`/drivers/${id}/account`)).data
  });
  const row = (presence.data ?? []).find(item => item.driverId === id);
  const historyServiceId = row?.activeServices?.[0]?.id ?? '';
  const history = useQuery({
    queryKey: [...keys.locations(id), historyServiceId],
    enabled: Boolean(historyServiceId && hasPermission(session.workspace, 'tracking.history')),
    queryFn: async () => (await api<{ recordedAt: string }[]>(`/drivers/${id}/locations?serviceId=${encodeURIComponent(historyServiceId)}`)).data
  });
  const driver = useQuery({
    queryKey: ['driver', id],
    enabled: hasPermission(session.workspace, 'employees.manage'),
    queryFn: async () => (await api<{ id: string; employeeId: string; name: string; photoAttachmentId?: string | null }>(`/drivers/${id}`)).data
  });

  return (
    <BootGate>
      <Screen>
        <Header title={row?.name || driver.data?.name || 'Driver'} onBack={goBack} />
        {driver.data ? (
          <EmployeePhotoEditor
            employeeId={driver.data.employeeId}
            name={driver.data.name}
            photoAttachmentId={driver.data.photoAttachmentId}
            canEdit
            onChanged={() => { driver.refetch(); presence.refetch(); }}
          />
        ) : row ? <EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} size={56} /> : null}
        {presence.isLoading ? <LoadingState /> : null}
        {presence.error ? <ErrorState message={presence.error instanceof Error ? presence.error.message : 'Driver not available'} onRetry={() => presence.refetch()} /> : null}
        {!presence.isLoading && !row ? (
          <Card>
            <Text style={type.section}>Not on an active service</Text>
            <Text style={type.meta}>Live location is shown only while this driver has an accepted service.</Text>
          </Card>
        ) : null}
        {row ? (
          <Card>
            <Text style={type.section}>{row.workState || row.status}</Text>
            <Text style={type.meta}>{row.interrupted ? 'Tracking interrupted' : row.freshness === 'live' ? 'Live' : row.freshness || (row.live ? 'Live' : 'Not live')}</Text>
            <Text style={type.meta}>Device: {row.deviceHealth || 'Not reported'}</Text>
            <Text style={type.meta}>Server: {row.serverHealth || 'ok'}</Text>
            {row.location?.accuracy != null ? <Text style={type.meta}>Accuracy {Math.round(row.location.accuracy)} m</Text> : null}
            {row.location ? <Text style={type.body}>{row.location.lat.toFixed(5)}, {row.location.lng.toFixed(5)}</Text> : <Text style={type.meta}>No location recorded</Text>}
            {(row.activeServices ?? []).map(service => (
              <Text key={service.id} style={type.meta}>{service.reference} · {service.status}</Text>
            ))}
          </Card>
        ) : null}
        {account.data ? (
          <Card>
            <Text style={type.section}>Balances</Text>
            <MoneyText label="Company owes" minor={account.data.companyOwesMinor} money={session.money} />
            <MoneyText label="Driver owes" minor={account.data.driverOwesMinor} money={session.money} />
          </Card>
        ) : null}
        {history.data ? <Text style={type.meta}>{history.data.length} location history points for the current service</Text> : null}
      </Screen>
    </BootGate>
  );
}
