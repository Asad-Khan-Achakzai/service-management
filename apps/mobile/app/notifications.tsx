import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_LABELS, mobilePath } from '@vsp/shared';
import { api } from '../src/api';
import { queryClient } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import type { NotificationRow } from '../src/types';
import { useAppBack } from '../src/navigation/useAppBack';
import { Button, Card, Choice, EmptyState, ErrorState, Header, LoadingState, Screen } from '../src/ui';

export default function NotificationsRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['notifications', unreadOnly, category],
    initialPageParam: '',
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20', paginated: '1' });
      if (unreadOnly) params.set('unread', '1');
      if (category) params.set('category', category);
      if (pageParam) params.set('cursor', pageParam);
      const result = await api<NotificationRow[]>(`/notifications?${params}`);
      return { items: result.data, nextCursor: result.meta?.nextCursor ?? null };
    },
    getNextPageParam: page => page.nextCursor || undefined
  });
  const rows = (list.data?.pages ?? []).flatMap(page => page.items);

  async function open(row: NotificationRow) {
    if (!row.readAt) {
      await api(`/notifications/${row.id}/read`, { method: 'POST', body: { source: 'inbox' } });
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    }
    const path = mobilePath(row.destination);
    router.push(path ?? `/notifications`);
    if (!path) return;
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Notifications" onBack={goBack} />
        <Button label="Settings" tone="secondary" onPress={() => router.push('/notification-settings')} />
        {session.workspace?.hasDriverProfile ? <Button label="Alert setup" tone="secondary" onPress={() => router.push('/alert-setup')} /> : null}
        <Button
          label="Mark all read"
          tone="secondary"
          disabled={!session.online}
          onPress={async () => {
            await api('/notifications/read-all', { method: 'POST', body: category ? { category } : {} });
            await queryClient.invalidateQueries({ queryKey: ['notifications'] });
          }}
        />
        <Choice label="Unread only" selected={unreadOnly} onPress={() => setUnreadOnly(value => !value)} />
        <Choice label="All categories" selected={!category} onPress={() => setCategory('')} />
        {NOTIFICATION_CATEGORIES.map(key => (
          <Choice key={key} label={NOTIFICATION_CATEGORY_LABELS[key]} selected={category === key} onPress={() => setCategory(key)} />
        ))}
        {list.isLoading ? <LoadingState /> : null}
        {list.error ? <ErrorState message={list.error instanceof Error ? list.error.message : 'Could not load notifications'} onRetry={() => list.refetch()} /> : null}
        {rows.length === 0 && !list.isLoading && !list.error ? <EmptyState title={unreadOnly || category ? 'Nothing matches these filters' : 'No notifications'} /> : null}
        {rows.map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.title}</Text>
            <Text style={type.body}>{row.body}</Text>
            <Text style={type.meta}>{row.readAt ? 'Read' : 'Unread'}</Text>
            <Button label="Open" tone="secondary" onPress={() => open(row)} />
          </Card>
        ))}
        {list.hasNextPage ? <Button label={list.isFetchingNextPage ? 'Loading' : 'Load more'} tone="secondary" onPress={() => list.fetchNextPage()} /> : null}
      </Screen>
    </BootGate>
  );
}
