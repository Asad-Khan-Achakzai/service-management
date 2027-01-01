import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { Image, Text } from 'react-native';
import { api, newKey } from '../../src/api';
import { assignmentStateCopy } from '../../src/copy.js';
import { callPhone, openNavigation } from '../../src/maps';
import { captureCompressedPhoto, uploadPersistedPhoto } from '../../src/media';
import { enqueueMedia } from '../../src/offline/outbox';
import { amountDueMinor, collectedMinor, parseMajorToMinor } from '../../src/money';
import { completionUiState } from '../../src/offline/logic';
import { enqueueOp, findOp, listOpenOps, mediaForParent } from '../../src/offline/outbox';
import { runSync } from '../../src/offline/sync';
import { readCache, readKv, writeCache } from '../../src/offline/cache';
import { beginOperation, getPending, reconcileComplete, sendPending } from '../../src/pending';
import { keys, queryClient } from '../../src/query';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { nextDriverLabel, nextDriverStatus, statusTone } from '../../src/status';
import { type } from '../../src/theme';
import type { ServiceJob } from '../../src/types';
import { useAppBack } from '../../src/navigation/useAppBack';
import { reconcileTracking } from '../../src/tracking/engine';
import { Button, Card, Choice, ErrorState, FreshnessBadge, Header, LoadingState, MoneyText, Screen, StatusBadge, StickyAction, SyncBadge, TextField } from '../../src/ui';
import { IntakeAttachmentList, NotesView } from '../../src/notes/NotesView';

export default function DriverJobRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession();
  const goBack = useAppBack();
  const [amount, setAmount] = useState('');
  const [tip, setTip] = useState('');
  const [notes, setNotes] = useState('');
  const [method, setMethod] = useState('cash');
  const [receiver, setReceiver] = useState<'driver' | 'company'>('driver');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [pendingState, setPendingState] = useState<string | null>(null);
  const [reconcileNote, setReconcileNote] = useState('');
  const [completionPhotos, setCompletionPhotos] = useState<{ localUri: string; attachmentId?: string; error?: string }[]>([]);
  const [confirmedLinks, setConfirmedLinks] = useState<{ id?: string }[]>([]);
  const [queuedAdvance, setQueuedAdvance] = useState(false);
  const detail = useQuery({
    queryKey: keys.driverJob(id),
    enabled: Boolean(id),
    queryFn: async () => {
      try {
        const data = (await api<ServiceJob>(`/driver/services/${id}`)).data;
        await writeCache('driverJob', id, data);
        return data;
      } catch (error) {
        const cached = await readCache<ServiceJob>('driverJob', id);
        if (cached) return cached.data;
        throw error;
      }
    }
  });
  const row = detail.data;
  const offer = row?.assignments?.find(item => item.id === row.currentAssignmentId) ?? row?.assignments?.[0];
  const remaining = offer?.expiresAt ? Math.max(0, Math.floor((new Date(offer.expiresAt).getTime() - now) / 1000)) : null;
  const phone = row?.contactPhone?.raw ?? row?.contactPhone?.normalized ?? row?.customer?.phones?.[0]?.raw ?? row?.customer?.phones?.[0]?.normalized ?? null;
  const custody = session.workspace?.policies?.defaultTipCustody;
  const moneyState = completionUiState({
    localComplete: pendingState === 'saved' || pendingState === 'waiting' || pendingState === 'submitted',
    localCollection: Boolean(amount.trim() || tip.trim() || pendingState),
    serverStatus: row?.status,
    paymentConfirmed: confirmedLinks.length > 0,
    tipConfirmed: confirmedLinks.length > 1 || (confirmedLinks.length > 0 && !amount.trim()),
    hasPayment: Boolean(amount.trim()),
    hasTip: Boolean(tip.trim())
  });

  useEffect(() => {
    if (!id) return;
    AsyncStorage.getItem(`draft:reject:${id}`).then(value => { if (value) setReason(value); });
    AsyncStorage.getItem(`draft:complete:${id}`).then(value => { if (value) setNotes(value); });
    findOp('complete', id).then(op => setPendingState(op?.state ?? null)).catch(() => undefined);
    findOp('advance', id).then(op => setQueuedAdvance(Boolean(op && op.state !== 'confirmed'))).catch(() => undefined);
    readKv<{ id?: string }[]>(`complete-links:${id}`).then(links => { if (links) setConfirmedLinks(links); }).catch(() => undefined);
    reconcileComplete(id).then(result => {
      if (result.outcome === 'committed') queryClient.invalidateQueries({ queryKey: keys.driverJob(id) });
      if (result.outcome === 'reconcile') {
        setReconcileNote('The server already shows this job completed, but the original payment and tip ids could not be recovered. Keep the collected cash record and ask a manager to reconcile.');
      }
    }).catch(() => undefined);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [id]);

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: keys.driverJob(id) });
    await queryClient.invalidateQueries({ queryKey: keys.driverJobs(true) });
    const op = await findOp('complete', id);
    setPendingState(op?.state ?? null);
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
      await reconcileTracking().catch(() => undefined);
      if (decision === 'rejected') {
        goBack();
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
      if (!session.online) {
        if (queuedAdvance) {
          setError('A previous status step is already saved locally and waiting to sync.');
          return;
        }
        await enqueueOp({
          kind: 'advance',
          path: `/driver/services/${row.id}/advance`,
          entityId: row.id,
          body: { to, version: row.version },
          clientOpId: newKey()
        });
        setQueuedAdvance(true);
        setPendingState('saved');
        setError('Saved locally. This step will sync when the connection returns. It is not confirmed yet.');
        return;
      }
      await api(`/driver/services/${row.id}/advance`, { method: 'POST', body: { to, version: row.version } });
      await reconcileTracking().catch(() => undefined);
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
      if (recovered.outcome === 'reconcile') {
        setReconcileNote('Completion needs reconciliation. Local collection details were kept.');
        return;
      }
      const amountMinor = amount.trim() ? parseMajorToMinor(amount) : null;
      const tipMinor = tip.trim() ? parseMajorToMinor(tip) : null;
      if (amount.trim() && (amountMinor == null || amountMinor <= 0)) throw new Error('Enter the collected amount in major units, for example 12.50');
      if (tip.trim() && (tipMinor == null || tipMinor <= 0)) throw new Error('Enter the tip in major units, for example 2.00');
      if (amountMinor != null && amountMinor > amountDueMinor(row)) throw new Error('The payment is more than the amount still outstanding');
      const existing = recovered.operation ?? await getPending('complete', row.id);
      const clientOpId = existing?.clientOpId ?? newKey();
      const body = existing?.body ?? {
        version: row.version,
        payments: amountMinor ? [{ sourceKey: newKey(), amountMinor, method, receiverType: receiver }] : [],
        tips: tipMinor ? [{ sourceKey: newKey(), amountMinor: tipMinor, ...(custody ? { custody } : {}) }] : [],
        photoAttachmentIds: [] as string[]
      };
      if (row.type?.requirements?.photos && completionPhotos.length === 0) throw new Error('This service requires at least one photo before completion.');
      const photoAttachmentIds: string[] = [];
      if (session.online) {
        for (const photo of completionPhotos) {
          if (photo.attachmentId) {
            photoAttachmentIds.push(photo.attachmentId);
            continue;
          }
          photoAttachmentIds.push(await uploadPersistedPhoto(photo.localUri, 'service'));
        }
        (body as { photoAttachmentIds: string[] }).photoAttachmentIds = photoAttachmentIds;
      }
      const operation = existing ?? beginOperation({
        kind: 'complete',
        path: `/driver/services/${row.id}/complete`,
        method: 'POST',
        serviceId: row.id,
        body,
        key: clientOpId
      });
      if (!session.online) {
        const queued = await enqueueOp({
          kind: 'complete',
          path: operation.path,
          entityId: row.id,
          body: operation.body,
          idempotencyKey: operation.key,
          clientOpId
        });
        for (const photo of completionPhotos) {
          if (!photo.attachmentId) await enqueueMedia({ parentOpId: queued.id, category: 'service', localUri: photo.localUri });
        }
        setPendingState('saved');
        setError('Saved locally. Completion and collection stay pending server confirmation.');
        return;
      }
      if (!existing) {
        (operation.body as { photoAttachmentIds: string[] }).photoAttachmentIds = photoAttachmentIds;
      }
      await sendPending(operation);
      await AsyncStorage.removeItem(`draft:complete:${row.id}`);
      await runSync();
      await reconcileTracking().catch(() => undefined);
      await reload();
    } catch (err) {
      const recovered = await reconcileComplete(row.id).catch(() => null);
      if (recovered?.outcome === 'committed') {
        await reload();
        return;
      }
      const open = await listOpenOps();
      const rejected = open.find(item => item.kind === 'complete' && item.entityId === row.id && item.state === 'rejected');
      if (rejected) {
        const media = await mediaForParent(rejected.id);
        setReconcileNote(`Completion was rejected: ${rejected.lastError}. Collected amounts and ${media.length} local photo(s) were kept for reconciliation.`);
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
            {nextLabel ? <Button label={busy ? 'Updating…' : nextLabel} disabled={busy || queuedAdvance} onPress={advance} /> : null}
            {row.status === 'in_progress' ? <Button label={busy ? 'Completing…' : 'Complete service'} disabled={busy} onPress={complete} /> : null}
          </StickyAction>
        ) : null}
      >
        <Header title={row?.reference ?? 'Job'} onBack={goBack} />
        {detail.isLoading ? <LoadingState /> : null}
        {detail.error ? <ErrorState message="This job is not available. It may have been rejected, expired, or assigned to someone else." onRetry={() => detail.refetch()} /> : null}
        {row ? (
          <>
            <StatusBadge label={assignmentStateCopy(row.status, offer?.state)} tone={statusTone(row.status)} />
            <SyncBadge state={pendingState} />
            <FreshnessBadge stale={!session.online} fetchedAt={null} />
            {row.status === 'assigned' && remaining != null ? <Text style={type.body}>Offer expires in {remaining}s</Text> : null}
            {row.status === 'assigned' ? <Text style={type.meta}>Accepting starts location sharing for this service until the job ends. Idle time is not tracked.</Text> : null}
            {pendingState ? (
              <Card>
                <Text style={type.section}>Completion status</Text>
                <Text style={type.meta}>Locally completed: {moneyState.locallyCompleted ? 'yes' : 'no'}</Text>
                <Text style={type.meta}>Locally collected: {moneyState.locallyCollected ? 'yes' : 'no'}</Text>
                <Text style={type.meta}>Server-confirmed completion: {moneyState.serverConfirmedCompletion ? 'yes' : 'pending'}</Text>
                <Text style={type.meta}>Server-confirmed payment: {moneyState.serverConfirmedPayment ? 'yes' : 'pending'}</Text>
                <Text style={type.meta}>Server-confirmed tip: {moneyState.serverConfirmedTip ? 'yes' : 'pending'}</Text>
              </Card>
            ) : null}
            {reconcileNote ? <Card><Text style={type.body}>{reconcileNote}</Text></Card> : null}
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
            <NotesView notes={row.notes} notesFormat={row.notesFormat} />
            <IntakeAttachmentList attachments={row.intakeAttachments} />
            <IntakeAttachmentList attachments={row.completionAttachments} title="Completion photos" />
            {row.status === 'in_progress' ? (
              <Card>
                <Text style={type.section}>Completion photos</Text>
                <Text style={type.meta}>{row.type?.requirements?.photos ? 'At least one photo is required. Maximum 6.' : 'Photos are optional. Maximum 6.'}</Text>
                {completionPhotos.map((photo, index) => (
                  <Card key={`${photo.localUri}-${index}`}>
                    <Image source={{ uri: photo.localUri }} style={{ height: 120, borderRadius: 8 }} />
                    <Text style={type.meta}>{photo.error ? 'Upload failed' : photo.attachmentId ? 'Upload completed' : 'Selected locally'}</Text>
                    <Button label="Retake" tone="secondary" onPress={async () => {
                      try {
                        const captured = await captureCompressedPhoto();
                        setCompletionPhotos(current => current.map((item, itemIndex) => itemIndex === index ? { localUri: captured.uri } : item));
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'The photo could not be retaken.');
                      }
                    }} />
                    <Button label="Remove" tone="secondary" onPress={() => setCompletionPhotos(current => current.filter((_, itemIndex) => itemIndex !== index))} />
                    {photo.error ? <Button label="Retry" tone="secondary" onPress={async () => {
                      try {
                        const attachmentId = await uploadPersistedPhoto(photo.localUri, 'service');
                        setCompletionPhotos(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, attachmentId, error: undefined } : item));
                      } catch (err) {
                        setCompletionPhotos(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, error: err instanceof Error ? err.message : 'Upload failed' } : item));
                      }
                    }} /> : null}
                  </Card>
                ))}
                {completionPhotos.length < 6 ? <Button label="Add completion photo" tone="secondary" onPress={async () => {
                  try {
                    const captured = await captureCompressedPhoto();
                    setCompletionPhotos(current => [...current, { localUri: captured.uri }]);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'The photo could not be added.');
                  }
                }} /> : null}
              </Card>
            ) : null}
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
