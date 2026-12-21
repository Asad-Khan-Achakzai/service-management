import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import { api } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { amountDueMinor, collectedMinor } from '../../src/money';
import { beginOperation, getPending, sendPending } from '../../src/pending';
import { keys, queryClient } from '../../src/query';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { statusTone } from '../../src/status';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, Card, ErrorState, Header, LoadingState, MoneyText, Screen, StatusBadge, TextField } from '../../src/ui';

export default function ServiceDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: keys.service(id),
    enabled: Boolean(id),
    queryFn: async () => (await api<ServiceJob>(`/services/${id}`)).data
  });
  const row = detail.data;
  const latest = row?.assignments?.[row.assignments.length - 1];

  async function verify() {
    if (!row) return;
    setError('');
    try {
      const existing = await getPending('verify', row.id);
      const operation = existing ?? beginOperation({
        kind: 'verify',
        path: `/services/${row.id}/verify`,
        method: 'POST',
        serviceId: row.id,
        body: { version: row.version }
      });
      await sendPending(operation);
      await queryClient.invalidateQueries({ queryKey: keys.service(row.id) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verify result is not confirmed.');
    }
  }

  async function sendBack() {
    if (!row) return;
    if (!reason.trim()) {
      setError('A return reason is required.');
      return;
    }
    setError('');
    try {
      await api(`/services/${row.id}/return`, { method: 'POST', body: { version: row.version, reason: reason.trim() } });
      await queryClient.invalidateQueries({ queryKey: keys.service(row.id) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return failed');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title={row?.reference ?? 'Service'} onBack={() => router.back()} />
        {detail.isLoading ? <LoadingState /> : null}
        {detail.error ? <ErrorState message={detail.error instanceof Error ? detail.error.message : 'Service not found'} onRetry={() => detail.refetch()} /> : null}
        {row ? (
          <>
            <StatusBadge label={assignmentStateCopy(row.status, latest?.state)} tone={statusTone(row.status)} />
            <Card>
              <Text style={type.section}>Customer</Text>
              <Text style={type.body}>{row.customer?.name || 'No customer'}</Text>
              <Text style={type.meta}>{row.vehicle ? `${row.vehicle.plate} · ${row.vehicle.make ?? ''} ${row.vehicle.model ?? ''}` : 'No vehicle'}</Text>
              <Text style={type.meta}>{row.location?.address || 'No pickup address'}</Text>
              {row.destination?.address ? <Text style={type.meta}>Destination: {row.destination.address}</Text> : null}
              {row.notes ? <Text style={type.body}>{row.notes}</Text> : null}
            </Card>
            <Card>
              <MoneyText label="Total" minor={row.pricing?.netMinor} money={session.money} />
              <MoneyText label="Collected" minor={collectedMinor(row)} money={session.money} />
              <MoneyText label="Due" minor={amountDueMinor(row)} money={session.money} />
              <Text style={type.meta}>Payment status: {row.paymentStatus}</Text>
            </Card>
            {session.workspace?.capabilities.review && row.status === 'pending_review' ? (
              <Card>
                <Button label="Verify" disabled={!session.online} onPress={verify} />
                <TextField label="Return reason" value={reason} onChangeText={setReason} />
                <Button label="Return for correction" tone="secondary" disabled={!session.online} onPress={sendBack} />
              </Card>
            ) : null}
            {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
          </>
        ) : null}
      </Screen>
    </BootGate>
  );
}
