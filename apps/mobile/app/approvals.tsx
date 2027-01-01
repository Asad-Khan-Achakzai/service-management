import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { api, newKey } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { isOwnerIdentity } from '../src/role';
import { keys, queryClient } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen, TextField } from '../src/ui';

type ApprovalRow = {
  id: string;
  type: string;
  status: string;
  requestedBy: string;
  note?: string | null;
  createdAt?: string;
};

export default function ApprovalsRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const owner = isOwnerIdentity(session.workspace);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const list = useQuery({
    queryKey: keys.approvals,
    queryFn: async () => (await api<ApprovalRow[]>('/approvals?status=pending')).data
  });

  async function decide(id: string, decision: 'approved' | 'rejected') {
    setError('');
    try {
      await api(`/approvals/${id}/decide`, {
        method: 'POST',
        body: { decision, note: note.trim() || undefined },
        idempotencyKey: newKey()
      });
      await queryClient.invalidateQueries({ queryKey: keys.approvals });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Approvals" onBack={goBack} />
        {!owner ? <Text style={type.meta}>You can see requests you submitted. Only an owner role can decide.</Text> : null}
        {list.isLoading ? <LoadingState /> : null}
        {list.error ? <ErrorState message={list.error instanceof Error ? list.error.message : 'Could not load approvals'} onRetry={() => list.refetch()} /> : null}
        {(list.data ?? []).length === 0 && !list.isLoading ? <EmptyState title="No pending approvals" /> : null}
        {owner ? <TextField label="Decision note" value={note} onChangeText={setNote} /> : null}
        {(list.data ?? []).map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.type.replaceAll('_', ' ')}</Text>
            <Text style={type.meta}>{row.status}</Text>
            {owner && row.status === 'pending' ? (
              <>
                <Button label="Approve" disabled={!session.online} onPress={() => decide(row.id, 'approved')} />
                <Button label="Reject" tone="danger" disabled={!session.online} onPress={() => decide(row.id, 'rejected')} />
              </>
            ) : null}
          </Card>
        ))}
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
      </Screen>
    </BootGate>
  );
}
