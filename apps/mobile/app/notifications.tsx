import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api, apiList } from '../src/api';
import { keys, queryClient } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import type { NotificationRow } from '../src/types';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../src/ui';

export default function NotificationsRoute() {
  const session = useSession();
  const list = useQuery({
    queryKey: keys.notifications,
    queryFn: async () => (await apiList<NotificationRow>('/notifications?limit=20')).items
  });
  const rows = [...(list.data ?? [])].sort((a, b) => Number(Boolean(a.readAt)) - Number(Boolean(b.readAt)));

  async function open(row: NotificationRow) {
    if (!row.readAt) {
      await api(`/notifications/${row.id}/read`, { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: keys.notifications });
    }
    if (row.link === '/driver' || row.link?.startsWith('/driver')) {
      router.push('/(driver)/jobs');
      return;
    }
    if (row.link?.startsWith('/services/')) {
      router.push(`/service/${row.link.split('/').pop()}`);
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Notifications" onBack={() => router.back()} />
        <Button
          label="Mark all read"
          tone="secondary"
          disabled={!session.online}
          onPress={async () => {
            await api('/notifications/read-all', { method: 'POST' });
            await queryClient.invalidateQueries({ queryKey: keys.notifications });
          }}
        />
        {list.isLoading ? <LoadingState /> : null}
        {list.error ? <ErrorState message={list.error instanceof Error ? list.error.message : 'Could not load notifications'} onRetry={() => list.refetch()} /> : null}
        {rows.length === 0 && !list.isLoading ? <EmptyState title="No notifications" /> : null}
        {rows.map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.title}</Text>
            <Text style={type.body}>{row.body}</Text>
            <Text style={type.meta}>{row.readAt ? 'Read' : 'Unread'}</Text>
            <Button label="Open" tone="secondary" onPress={() => open(row)} />
          </Card>
        ))}
      </Screen>
    </BootGate>
  );
}
