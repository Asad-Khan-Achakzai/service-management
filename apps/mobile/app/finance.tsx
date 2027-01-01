import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { api } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { keys } from '../src/query';
import { hasPermission } from '../src/role';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { Card, EmptyState, ErrorState, Header, LoadingState, Screen } from '../src/ui';

export default function FinanceRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const allowed = hasPermission(session.workspace, 'finance.reports.view');
  const trial = useQuery({
    queryKey: keys.trialBalance,
    enabled: allowed,
    queryFn: async () => (await api<{ debits: number; credits: number; balanced: boolean }>('/ledger/trial-balance')).data
  });

  return (
    <BootGate>
      <Screen>
        <Header title="Finance" subtitle="Reports stay online" onBack={goBack} />
        {!allowed ? <EmptyState title="Finance reports are not available" /> : null}
        {trial.isLoading ? <LoadingState /> : null}
        {trial.error ? <ErrorState message={trial.error instanceof Error ? trial.error.message : 'Could not load trial balance'} onRetry={() => trial.refetch()} /> : null}
        {trial.data ? (
          <Card>
            <Text style={type.section}>Trial balance</Text>
            <Text style={type.body}>Debits {trial.data.debits}</Text>
            <Text style={type.body}>Credits {trial.data.credits}</Text>
            <Text style={type.meta}>{trial.data.balanced ? 'Balanced' : 'Out of balance'}</Text>
          </Card>
        ) : null}
      </Screen>
    </BootGate>
  );
}
