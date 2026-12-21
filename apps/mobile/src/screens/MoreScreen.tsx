import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api } from '../api';
import { keys, queryClient } from '../query';
import { useSession } from '../session';
import { type } from '../theme';
import { Button, Card, Header, MoneyText, Screen } from '../ui';

type Device = { deviceId: string; lastSeenAt?: string | null; active?: boolean };

export function MoreScreen({ driver }: { driver?: boolean }) {
  const session = useSession();
  const devices = useQuery({
    queryKey: keys.devices,
    queryFn: async () => (await api<Device[]>('/auth/devices')).data
  });
  const account = useQuery({
    queryKey: keys.driverAccount,
    enabled: Boolean(driver && session.workspace?.hasDriverProfile),
    queryFn: async () => (await api<{ companyOwesMinor: number; driverOwesMinor: number; netMinor: number }>('/driver/account')).data
  });

  return (
    <Screen>
      <Header title="More" subtitle={session.workspace?.user.email ?? undefined} />
      <Card>
        <Text style={type.section}>{session.workspace?.user.name}</Text>
        <Text style={type.meta}>{session.workspace?.currency ? `Currency ${session.workspace.currency}` : 'Currency is not set for this company'}</Text>
      </Card>
      {driver && account.data ? (
        <Card>
          <Text style={type.section}>Account</Text>
          <MoneyText label="Company owes" minor={account.data.companyOwesMinor} money={session.money} />
          <MoneyText label="You owe" minor={account.data.driverOwesMinor} money={session.money} />
          <MoneyText label="Net" minor={account.data.netMinor} money={session.money} />
        </Card>
      ) : null}
      {session.workspace?.hasDriverProfile && session.workspace.surfaces.includes('operations') && !driver ? (
        <Button label="My jobs" onPress={() => router.push('/(driver)/jobs')} />
      ) : null}
      {driver && session.workspace?.surfaces.includes('operations') ? (
        <Button label="Operations" tone="secondary" onPress={() => router.push('/(manager)')} />
      ) : null}
      <Button label="Notifications" tone="secondary" onPress={() => router.push('/notifications')} />
      {driver ? <Button label="Job history" tone="secondary" onPress={() => router.push('/history')} /> : null}
      <Text style={type.section}>Devices</Text>
      {(devices.data ?? []).map(device => (
        <Card key={device.deviceId}>
          <Text style={type.body}>{device.deviceId}</Text>
          <Text style={type.meta}>{device.active ? 'Active' : 'Revoked'}</Text>
          <Button
            label="Revoke device"
            tone="danger"
            disabled={!session.online}
            onPress={async () => {
              await api(`/auth/devices/${device.deviceId}/revoke`, { method: 'POST' });
              await queryClient.invalidateQueries({ queryKey: keys.devices });
            }}
          />
        </Card>
      ))}
      <Button label="Sign out" tone="secondary" onPress={() => session.logout()} />
    </Screen>
  );
}
