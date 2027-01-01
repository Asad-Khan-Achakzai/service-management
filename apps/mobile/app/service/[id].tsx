import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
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
import type { Candidate, ServiceJob } from '../../src/types';
import { useAppBack } from '../../src/navigation/useAppBack';
import { Button, Card, ErrorState, Header, LoadingState, MoneyText, Screen, StatusBadge, TextField } from '../../src/ui';
import { IntakeAttachmentList, NotesView } from '../../src/notes/NotesView';

export default function ServiceDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession();
  const goBack = useAppBack();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: keys.service(id),
    enabled: Boolean(id),
    queryFn: async () => (await api<ServiceJob>(`/services/${id}`)).data
  });
  const row = detail.data;
  const latest = row?.assignments?.[row.assignments.length - 1];
  const recs = useQuery({
    queryKey: keys.recommendations(id ?? ''),
    enabled: Boolean(id && row?.status === 'pending_assignment' && session.workspace?.capabilities.assign),
    queryFn: async () => {
      const result = await api<Candidate[]>(`/services/${id}/recommendations`);
      return Array.isArray(result.data) ? result.data : [];
    }
  });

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

  async function offer(driverId: string) {
    if (!row) return;
    setError('');
    try {
      const existing = await getPending('assign', row.id);
      const operation = existing ?? beginOperation({
        kind: 'assign',
        path: `/services/${row.id}/assign`,
        method: 'POST',
        serviceId: row.id,
        body: { driverId, version: row.version }
      });
      await sendPending(operation);
      await queryClient.invalidateQueries({ queryKey: keys.service(row.id) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assignment result is not confirmed.');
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
        <Header title={row?.title || row?.reference || 'Service'} subtitle={row?.title ? row.reference : undefined} onBack={goBack} />
        {detail.isLoading ? <LoadingState /> : null}
        {detail.error ? <ErrorState message={detail.error instanceof Error ? detail.error.message : 'Service not found'} onRetry={() => detail.refetch()} /> : null}
        {row ? (
          <>
            <StatusBadge label={assignmentStateCopy(row.status, latest?.state)} tone={statusTone(row.status)} />
            <Card>
              <Text style={type.section}>Customer</Text>
              <Text style={type.body}>{row.customer?.name || 'No customer'}</Text>
              <Text style={type.meta}>{row.contactPhone?.raw || row.contactPhone?.normalized || row.customer?.phones?.[0]?.raw || 'No customer phone number'}</Text>
              <Text style={type.meta}>{row.vehicle ? `${row.vehicle.plate} · ${row.vehicle.make ?? ''} ${row.vehicle.model ?? ''}` : 'No vehicle'}</Text>
              <Text style={type.meta}>{row.location?.address || 'No pickup address'}</Text>
              {row.location?.coordinates?.length === 2 ? <Text style={type.meta}>{row.location.coordinates[1]}, {row.location.coordinates[0]}</Text> : null}
              {row.destination?.address || row.destination?.coordinates?.length === 2 ? (
                <Text style={type.meta}>
                  Destination: {row.destination?.address || 'Pin set'}
                  {row.destination?.coordinates?.length === 2 ? ` · ${row.destination.coordinates[1]}, ${row.destination.coordinates[0]}` : ''}
                </Text>
              ) : null}
            </Card>
            <NotesView notes={row.notes} notesFormat={row.notesFormat} />
            <IntakeAttachmentList attachments={row.intakeAttachments} />
            <IntakeAttachmentList attachments={row.completionAttachments} title="Completion photos" />
            {row.status === 'pending_assignment' && session.workspace?.capabilities.assign ? (
              <Card>
                <Text style={type.section}>Offer a driver</Text>
                <Text style={type.meta}>This job is awaiting assignment. Sending an offer does not mean the driver has accepted.</Text>
                {(recs.data ?? []).map(driver => (
                  <Button
                    key={driver.id}
                    label={driver.eligible ? `Offer ${driver.name || driver.id}` : `${driver.name || driver.id} · ${driver.excludedReason}`}
                    disabled={!session.online || driver.eligible === false}
                    onPress={() => offer(driver.id)}
                  />
                ))}
              </Card>
            ) : null}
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
