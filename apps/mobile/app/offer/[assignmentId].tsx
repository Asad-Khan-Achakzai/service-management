import { useEffect, useMemo, useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { REJECT_REASONS } from '@vsp/shared';
import { BootGate } from '../../src/screens/Gate';
import { answerOffer, loadOffer, markSeen, type DriverOffer } from '../../src/offers/respond';
import { startOfferSound, stopOfferSound } from '../../src/offers/sound';
import { incomingOfferNative } from '../../src/push/native';
import { type } from '../../src/theme';
import { Button, Card, Choice, ErrorState, Header, LoadingState, Screen } from '../../src/ui';
import { useAppBack } from '../../src/navigation/useAppBack';

export default function OfferRoute() {
  const { assignmentId, action } = useLocalSearchParams<{ assignmentId: string; action?: string }>();
  const goBack = useAppBack();
  const [offer, setOffer] = useState<DriverOffer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(action === 'reject');
  const [reason, setReason] = useState<(typeof REJECT_REASONS)[number]>('Too far');
  const [now, setNow] = useState(Date.now());
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    if (!assignmentId) return;
    let closed = false;
    void loadOffer(assignmentId)
      .then(row => {
        if (closed) return;
        setOffer(row);
        setOffset(new Date(row.serverTime).getTime() - Date.now());
        void markSeen(assignmentId);
        if (row.open) void startOfferSound();
      })
      .catch(err => setError(err instanceof Error ? err.message : 'This offer could not be loaded.'));
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      closed = true;
      clearInterval(timer);
      void stopOfferSound();
    };
  }, [assignmentId]);

  const left = useMemo(() => {
    if (!offer) return 0;
    return Math.max(0, Math.ceil((new Date(offer.expiresAt).getTime() - (now + offset)) / 1000));
  }, [offer, now, offset]);

  useEffect(() => {
    if (!offer?.open || left > 0 || !assignmentId) return;
    void stopOfferSound();
    incomingOfferNative.stopOffer(assignmentId);
    void loadOffer(assignmentId).then(setOffer).catch(() => undefined);
  }, [left, offer?.open, assignmentId]);

  async function answer(decision: 'accepted' | 'rejected') {
    if (!assignmentId) return;
    setBusy(true);
    setError('');
    try {
      const result = await answerOffer(assignmentId, decision, decision === 'rejected' ? reason : undefined);
      if (decision === 'accepted' && result.serviceId) {
        router.replace(`/job/${result.serviceId}`);
        return;
      }
      router.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The answer was not sent.');
      const current = await loadOffer(assignmentId).catch(() => null);
      if (current) setOffer(current);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (action === 'accept' && offer?.open && !busy) void answer('accepted');
  }, [action, offer?.open]);

  return (
    <BootGate>
      <Screen>
        <Header title="Incoming service assignment" onBack={goBack} />
        {!offer && !error ? <LoadingState /> : null}
        {error ? <ErrorState message={error} onRetry={() => assignmentId && loadOffer(assignmentId).then(setOffer)} /> : null}
        {offer ? (
          <Card>
            <Text style={type.title}>{offer.service.reference}</Text>
            <Text style={type.body}>{offer.service.type || offer.service.title}</Text>
            {offer.open ? <Text style={type.section}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left</Text> : null}
            {offer.service.vehicle ? <Text style={type.body}>{[offer.service.vehicle.make, offer.service.vehicle.model].filter(Boolean).join(' ')}</Text> : null}
            {offer.service.location?.address ? <Text style={type.body}>{offer.service.location.address}</Text> : null}
            {!offer.open ? <Text style={type.body}>{offer.closeReason === 'expired' || offer.state === 'expired' ? 'This offer expired.' : 'This offer is no longer available.'}</Text> : null}
            {offer.open && !rejecting ? (
              <>
                <Button label={busy ? 'Confirming' : 'Accept'} loading={busy} onPress={() => answer('accepted')} />
                <Button label="Reject" tone="secondary" disabled={busy} onPress={() => setRejecting(true)} />
              </>
            ) : null}
            {offer.open && rejecting ? (
              <>
                {REJECT_REASONS.map(item => <Choice key={item} label={item} selected={reason === item} onPress={() => setReason(item)} />)}
                <Button label={busy ? 'Confirming' : 'Send rejection'} loading={busy} tone="danger" onPress={() => answer('rejected')} />
              </>
            ) : null}
          </Card>
        ) : null}
      </Screen>
    </BootGate>
  );
}
