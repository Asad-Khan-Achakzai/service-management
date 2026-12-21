import { Redirect } from 'expo-router';
import { type ReactNode } from 'react';
import { Button, Card, ErrorState, LoadingState, Screen } from '../ui';
import { useSession } from '../session';
import { Text } from 'react-native';
import { type } from '../theme';

export function BootGate({ children }: { children: ReactNode }) {
  const session = useSession();
  if (session.status === 'booting') return <LoadingState label="Restoring session" />;
  if (session.status === 'signedOut') return <Redirect href="/(auth)/login" />;
  if (session.status === 'offline' || session.status === 'error') {
    return (
      <Screen>
        <Card>
          <Text style={type.title}>{session.status === 'offline' ? 'You are offline' : 'Workspace unavailable'}</Text>
          <Text style={type.meta}>{session.message || 'Credentials are still stored. Retry when the connection returns.'}</Text>
          <Button label="Retry" onPress={() => session.retry()} />
        </Card>
      </Screen>
    );
  }
  if (!session.workspace) return <ErrorState message="Workspace is missing." onRetry={() => session.retry()} />;
  return <>{children}</>;
}
