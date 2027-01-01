import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { api } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { keys, queryClient } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { Button, Card, Header, Screen } from '../src/ui';

type Device = { deviceId: string; lastSeenAt?: string | null; active?: boolean };

export default function DevicesRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const devices = useQuery({
    queryKey: keys.devices,
    queryFn: async () => (await api<Device[]>('/auth/devices')).data
  });
  const rows = [...(devices.data ?? [])].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
  const visible = rows.filter(device => device.active).slice(0, 8);
  const hidden = Math.max(0, rows.filter(device => device.active).length - visible.length);
  const revoked = rows.filter(device => !device.active).length;

  return (
    <BootGate>
      <Screen>
        <Header title="Devices" onBack={goBack} />
        {visible.map(device => (
          <Card key={device.deviceId}>
            <Text style={type.body}>{device.deviceId}</Text>
            <Text style={type.meta}>Active</Text>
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
        {hidden > 0 ? <Text style={type.meta}>{hidden} more active devices are hidden on this screen.</Text> : null}
        {revoked > 0 ? <Text style={type.meta}>{revoked} revoked devices are omitted from this list.</Text> : null}
      </Screen>
    </BootGate>
  );
}
