import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import { api, newKey } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { callPhone, openNavigation } from '../../src/maps';
import { captureAndUpload } from '../../src/media';
import { amountDueMinor, collectedMinor, parseMajorToMinor } from '../../src/money';
import { beginOperation, getPending, reconcileComplete, sendPending } from '../../src/pending';
import { keys, queryClient } from '../../src/query';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { nextDriverLabel, nextDriverStatus, statusTone } from '../../src/status';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { Button, Card, Choice, ErrorState, Header, LoadingState, MoneyText, Screen, StatusBadge, StickyAction, TextField } from '../../src/ui';

export default function DriverJobRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession();
  const [amount, setAmount] = useState('');
  const [tip, setTip] = useState('');
  const [notes, setNotes] = useState('');
  const [method, setMethod] = useState('cash');
  const [receiver, setReceiver] = useState<'driver' | 'company'>('driver');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const detail = useQuery({
    queryKey: keys.driverJob(id),
    enabled: Boolean(id),
    queryFn: async () => (await api<ServiceJob>(`/driver/services/${id}`)).data
  });
  const row = detail.data;
  const offer = row?.assignments?.find(item => item.id === row.currentAssignmentId) ?? row?.assignments?.[0];
  const remaining = offer?.expiresAt ? Math.max(0, Math.floor((new Date(offer.expiresAt).getTime() - now) / 1000)) : null;
  const phone = row?.customer?.phones?.[0]?.raw ?? row?.customer?.phones?.[0]?.normalized ?? null;
  const custody = session.workspace?.policies?.defaultTipCustody;

  useEffect(() => {
    if (!id) return;
    AsyncStorage.getItem(`draft:reject:${id}`).then(value => { if (value) setReason(value); });
    AsyncStorage.getItem(`draft:complete:${id}`).then(value => { if (value) setNotes(value); });
    reconcileComplete(id).then(result => {
      if (result.outcome === 'committed') queryClient.invalidateQueries({ queryKey: keys.driverJob(id) });
    }).catch(() => undefined);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [id]);

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: keys.driverJob(id) });
    await queryClient.invalidateQueries({ queryKey: keys.driverJobs(true) });
  }

  async function respond(decision: 'accepted' | 'rejected') {
    if (!row?.currentAssignmentId) return;
    setBusy(true);
    setError('');
    try {
      if (decision === 'rejected' && !reason.trim()) throw new Error('A rejection reason is required.');
      await api(`/driver/assignments/${row.currentAssignmentId}/respond`, {
        method: 'POST',
        body: decision === 'rejected' ? { decision, reason: reason.trim() } : { decision }
      });
      await queryClient.invalidateQueries({ queryKey: keys.driverJobs(true) });
      await queryClient.invalidateQueries({ queryKey: keys.driverJob(id) });
      if (decision === 'rejected') {
        router.back();
        return;
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Offer response failed');
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function advance() {
    if (!row) return;
    const to = nextDriverStatus(row.status);
    if (!to) return;
    setBusy(true);
    setError('');
    try {
      await api(`/driver/services/${row.id}/advance`, { method: 'POST', body: { to, version: row.version } });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status could not be updated');
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function complete() {
    if (!row) return;
    setBusy(true);
    setError('');
    try {
      const recovered = await reconcileComplete(row.id);
      if (recovered.outcome === 'committed') {
        await reload();
        return;
      }
      const amountMinor = amount.trim() ? parseMajorToMinor(amount) : null;
      const tipMinor = tip.trim() ? parseMajorToMinor(tip) : null;
      if (amount.trim() && (amountMinor == null || amountMinor <= 0)) throw new Error('Enter the collected amount in major units, for example 12.50');
      if (tip.trim() && (tipMinor == null || tipMinor <= 0)) throw new Error('Enter the tip in major units, for example 2.00');
      if (amountMinor != null && amountMinor > amountDueMinor(row)) throw new Error('The payment is more than the amount still outstanding');
      const existing = recovered.operation ?? await getPending('complete', row.id);
      let photoAttachmentIds = (existing?.body as { photoAttachmentIds?: string[] } | undefined)?.photoAttachmentIds;
      if (!existing && row.type?.requirements?.photos) {
        photoAttachmentIds = [await captureAndUpload('service')];
      }
      if (!existing && row.type?.requirements?.photos && (!photoAttachmentIds || photoAttachmentIds.length === 0)) {
        throw new Error('This service requires at least one photo before completion');
      }
      const body = existing?.body ?? {
        version: row.version,
        payments: amountMinor ? [{ sourceKey: newKey(), amountMinor, method, receiverType: receiver }] : [],
        tips: tipMinor ? [{ sourceKey: newKey(), amountMinor: tipMinor, ...(custody ? { custody } : {}) }] : [],
        photoAttachmentIds
      };
      const operation = existing ?? beginOperation({
        kind: 'complete',
        path: `/driver/services/${row.id}/complete`,
        method: 'POST',
        serviceId: row.id,
        body
      });
      await sendPending(operation);
      await AsyncStorage.removeItem(`draft:complete:${row.id}`);
      await reload();
    } catch (err) {
      const recovered = await reconcileComplete(row.id).catch(() => null);
      if (recovered?.outcome === 'committed') {
        await reload();
        return;
      }
      setError(err instanceof Error ? err.message : 'Result not confirmed. Checking the server.');
      await reload();
    } finally {
      setBusy(false);
    }
  }

  const nextLabel = row ? nextDriverLabel(row.status) : null;

  return (
    <BootGate>
      <Screen
        footer={row && (row.status === 'assigned' || nextLabel || row.status === 'in_progress') ? (
          <StickyAction>
            {row.status === 'assigned' ? <Button label={busy ? 'Accepting…' : 'Accept offer'} disabled={!session.online || busy} onPress={() => respond('accepted')} /> : null}
            {nextLabel ? <Button label={busy ? 'Updating…' : nextLabel} disabled={!session.online || busy} onPress={advance} /> : null}
            {row.status === 'in_progress' ? <Button label={busy ? 'Completing…' : 'Complete service'} disabled={!session.online || busy} onPress={complete} /> : null}
          </StickyAction>
        ) : null}
      >
        <Header title={row?.reference ?? 'Job'} onBack={() => router.back()} />
        {detail.isLoading ? <LoadingState /> : null}
        {detail.error ? <ErrorState message="This job is not available. It may have been rejected, expired, or assigned to someone else." onRetry={() => detail.refetch()} /> : null}
        {row ? (
          <>
            <StatusBadge label={assignmentStateCopy(row.status, offer?.state)} tone={statusTone(row.status)} />
            {row.status === 'assigned' && remaining != null ? <Text style={type.body}>Offer expires in {remaining}s</Text> : null}
            <Card>
              <Text style={type.section}>Customer</Text>
              <Text style={type.body}>{row.customer?.name || 'No customer'}</Text>
              {phone ? <Button label={`Call ${phone}`} tone="secondary" onPress={async () => { const message = await callPhone(phone); if (message) setError(message); }} /> : <Text style={type.meta}>No phone number is available.</Text>}
            </Card>
            <Card>
              <Text style={type.section}>Pickup</Text>
              <Text style={type.body}>{row.location?.address || 'No pickup address'}</Text>
              <Button label="Navigate to pickup" tone="secondary" onPress={async () => { const message = await openNavigation(row.location ?? null); if (message) setError(message); }} />
            </Card>
            {row.destination ? (
              <Card>
                <Text style={type.section}>Destination</Text>
                <Text style={type.body}>{row.destination.address || 'No destination address'}</Text>
                <Button label="Navigate to destination" tone="secondary" onPress={async () => { const message = await openNavigation(row.destination ?? null); if (message) setError(message); }} />
              </Card>
            ) : null}
            <Card>
              <Text style={type.section}>Vehicle</Text>
              <Text style={type.body}>{row.vehicle ? `${row.vehicle.plate} · ${row.vehicle.make ?? ''} ${row.vehicle.model ?? ''}` : 'No vehicle on this job'}</Text>
            </Card>
            {row.notes ? <Card><Text style={type.section}>Notes</Text><Text style={type.body}>{row.notes}</Text></Card> : null}
            <Card>
              <Text style={type.section}>Payment</Text>
              <MoneyText label="Total" minor={row.pricing?.netMinor} money={session.money} />
              <MoneyText label="Collected" minor={collectedMinor(row)} money={session.money} />
              <MoneyText label="Due" minor={amountDueMinor(row)} money={session.money} />
              <Text style={type.meta}>Status: {row.paymentStatus}</Text>
            </Card>
            {row.type?.requirements?.photos ? <Text style={type.meta}>This service requires at least one photo before completion.</Text> : null}
            {row.status === 'assigned' ? (
              <Card>
                <TextField
                  label="Rejection reason"
                  value={reason}
                  onChangeText={value => { setReason(value); AsyncStorage.setItem(`draft:reject:${id}`, value); }}
                />
                <Button label="Reject offer" tone="danger" disabled={!session.online || busy} onPress={() => respond('rejected')} />
              </Card>
            ) : null}
            {row.status === 'in_progress' ? (
              <Card>
                <Text style={type.section}>Collection</Text>
                <Text style={type.meta}>Leave the amount blank to complete unpaid. Partial amounts are allowed. Enter major units.</Text>
                <TextField label="Amount collected" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
                <TextField label="Tip" keyboardType="decimal-pad" value={tip} onChangeText={setTip} />
                {custody ? <Text style={type.meta}>Tip custody for this company: {custody.replaceAll('_', ' ')}</Text> : null}
                <TextField
                  label="Completion notes"
                  value={notes}
                  onChangeText={value => { setNotes(value); AsyncStorage.setItem(`draft:complete:${id}`, value); }}
                />
                <Text style={type.meta}>Notes stay on this device. The complete API does not store them.</Text>
                <Choice label="Cash" selected={method === 'cash'} onPress={() => setMethod('cash')} />
                <Choice label="Card" selected={method === 'card'} onPress={() => setMethod('card')} />
                <Choice label="Driver collects" selected={receiver === 'driver'} onPress={() => setReceiver('driver')} />
                <Choice label="Company collects" selected={receiver === 'company'} onPress={() => setReceiver('company')} />
              </Card>
            ) : null}
            {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
          </>
        ) : null}
      </Screen>
    </BootGate>
  );
}
