import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Image, Text, View } from 'react-native';
import { api } from '../api';
import { readGps } from '../location';
import { captureSelfie, uploadPersistedPhoto } from '../media';
import { useSession } from '../session';
import { type } from '../theme';
import { Button, Card, TextField } from '../ui';

function minutesLabel(value?: number) {
  if (value == null) return '';
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function formatCompanyTime(value: string | Date | null | undefined, timeZone?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'Asia/Dubai',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function punctualityLabel(value?: string | null) {
  if (value === 'early') return 'Early';
  if (value === 'on_time') return 'On time';
  if (value === 'late') return 'Late';
  if (value === 'exceptional') return 'Exceptional';
  if (value === 'unscheduled') return 'Unscheduled';
  return value || '';
}

function punctualityOffset(row?: { punctuality?: string; earlyMinutes?: number; lateMinutes?: number } | null) {
  if (!row?.punctuality) return '';
  if (row.punctuality === 'early') return `${row.earlyMinutes ?? 0} min before scheduled start`;
  if (row.punctuality === 'late') return `${row.lateMinutes ?? 0} min after scheduled start`;
  return 'at scheduled start';
}

export function AttendanceCard() {
  const session = useSession();
  const workspace = session.workspace;
  const checkedIn = Boolean(workspace?.checkedIn);
  const requireGps = Boolean(workspace?.policies?.requireGps);
  const requireSelfie = workspace?.policies?.requireSelfie !== false;
  const shift = useQuery({
    queryKey: ['driver-shift'],
    enabled: Boolean(workspace?.hasDriverProfile),
    queryFn: async () => (await api<{ timeZone?: string; current?: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number } | null; openSession?: { checkInAt: string; punctuality?: string; lifecycle?: string; earlyMinutes?: number; lateMinutes?: number; shiftSnapshot?: { scheduledStartAt?: string } | null } | null }>('/driver/shift')).data
  });
  const [message, setMessage] = useState(checkedIn ? 'Checked in. Location is collected only while a service is active.' : 'Not checked in. Login does not start attendance.');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selfieUri, setSelfieUri] = useState<string | null>(null);
  const [exceptionReason, setExceptionReason] = useState('');
  const [needsException, setNeedsException] = useState(false);

  async function takeSelfie() {
    setBusy(true);
    setError('');
    try {
      const captured = await captureSelfie();
      setSelfieUri(captured.uri);
      setMessage('Review your selfie, then confirm check-in.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'A selfie is required to check in.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmCheckIn() {
    if (requireSelfie && !selfieUri) {
      setError('A selfie is required to check in.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const point = await readGps(requireGps);
      if (requireGps && (point?.accuracy == null)) throw new Error('GPS accuracy is required for check-in.');
      const selfieAttachmentId = selfieUri ? await uploadPersistedPhoto(selfieUri, 'selfie') : undefined;
      await api('/driver/check-in', {
        method: 'POST',
        idempotencyKey: `check-in-${selfieAttachmentId ?? Date.now()}`,
        body: { ...(point ? { lat: point.lat, lng: point.lng, accuracy: point.accuracy } : {}), ...(selfieAttachmentId ? { selfieAttachmentId } : {}) }
      });
      setSelfieUri(null);
      setMessage('Checked in. Location is collected only while a service is active.');
      await session.refreshWorkspace();
      await shift.refetch();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Check-in failed';
      setError(message);
      setNeedsException(/exceptional check-in/i.test(message));
    } finally {
      setBusy(false);
    }
  }

  async function requestException() {
    if (!selfieUri) {
      setError('A selfie is required to check in.');
      return;
    }
    if (!exceptionReason.trim()) {
      setError('A reason is required for an exceptional check-in.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const point = await readGps(requireGps);
      if (requireGps && (point?.accuracy == null)) throw new Error('GPS accuracy is required for check-in.');
      const selfieAttachmentId = await uploadPersistedPhoto(selfieUri, 'selfie');
      await api('/attendance/exceptions', {
        method: 'POST',
        body: { reason: exceptionReason.trim(), selfieAttachmentId, ...(point ? { lat: point.lat, lng: point.lng, accuracy: point.accuracy } : {}) }
      });
      setSelfieUri(null);
      setExceptionReason('');
      setNeedsException(false);
      setMessage('Exceptional check-in requested. A manager must approve it before attendance starts.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Exceptional check-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function checkOut() {
    setBusy(true);
    setError('');
    try {
      const tracking = await api<{ trackingMode: string }>('/driver/tracking-state').catch(() => null);
      if (tracking?.data.trackingMode === 'service') {
        setMessage('Attendance will close. Service tracking continues until the active service ends.');
      }
      await api('/driver/check-out', { method: 'POST', idempotencyKey: `check-out-${Date.now()}` });
      setSelfieUri(null);
      setMessage(tracking?.data.trackingMode === 'service' ? 'Checked out. Service tracking continues until the active service ends.' : 'Checked out.');
      await session.refreshWorkspace();
      await shift.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-out failed');
    } finally {
      setBusy(false);
    }
  }

  if (!workspace?.hasDriverProfile) return null;
  const current = shift.data?.current;
  const timeZone = shift.data?.timeZone || workspace?.timezone || workspace?.company?.timezone || 'Asia/Dubai';
  const openSession = shift.data?.openSession;
  return (
    <Card>
      <Text style={type.section}>Attendance</Text>
      <Text style={type.body}>{message}</Text>
      {current ? <Text style={type.meta}>{current.name} · {minutesLabel(current.startMinutes)}–{minutesLabel(current.endMinutes)} · grace {current.graceMinutes} min</Text> : <Text style={type.meta}>No shift is assigned for today.</Text>}
      {openSession ? <Text style={type.meta}>Checked in {formatCompanyTime(openSession.checkInAt, timeZone)} · scheduled start {formatCompanyTime(openSession.shiftSnapshot?.scheduledStartAt, timeZone)} · {punctualityLabel(openSession.punctuality)} · {punctualityOffset(openSession)}</Text> : null}
      {workspace.policies?.requireAttendance ? <Text style={type.meta}>This company requires attendance before a driver can be dispatched.</Text> : <Text style={type.meta}>Attendance is optional for this company.</Text>}
      {requireGps ? <Text style={type.meta}>A GPS fix and accuracy are required at check-in.</Text> : null}
      {!checkedIn ? <Text style={type.meta}>{requireSelfie ? 'A selfie is required at check-in. Use the front camera.' : 'A selfie is optional at check-in.'}</Text> : null}
      <Text style={type.meta}>Check-in and check-out stay online so the recorded time is the server event time.</Text>
      {!session.online ? <Text style={type.meta}>You are offline. Attendance buttons stay disabled until the server can confirm the event.</Text> : null}
      {selfieUri && !checkedIn ? (
        <View style={{ gap: 12 }}>
          <Image source={{ uri: selfieUri }} accessibilityLabel="Check-in selfie preview" style={{ width: '100%', height: 280, borderRadius: 12 }} />
        </View>
      ) : null}
      {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
      {!checkedIn && !selfieUri && requireSelfie ? <Button label={busy ? 'Opening camera…' : 'Check in with selfie'} onPress={takeSelfie} disabled={!session.online || busy} /> : null}
      {!checkedIn && !selfieUri && !requireSelfie ? <Button label={busy ? 'Checking in…' : 'Check in'} onPress={confirmCheckIn} disabled={!session.online || busy} /> : null}
      {!checkedIn && !selfieUri && !requireSelfie ? <Button label="Add optional selfie" tone="secondary" onPress={takeSelfie} disabled={!session.online || busy} /> : null}
      {!checkedIn && selfieUri ? (
        <>
          <Button label={busy ? 'Checking in…' : 'Confirm check-in'} onPress={confirmCheckIn} disabled={!session.online || busy} />
          <Button label="Retake selfie" tone="secondary" onPress={takeSelfie} disabled={!session.online || busy} />
        </>
      ) : null}
      {!checkedIn && (needsException || !current) ? (
        <>
          <Text style={type.meta}>If normal check-in is blocked, request an exceptional check-in with a reason. Approval does not by itself authorize dispatch.</Text>
          <Button label="Use selfie for exceptional request" tone="secondary" onPress={takeSelfie} disabled={!session.online || busy} />
        </>
      ) : null}
      {!checkedIn && selfieUri && (needsException || !current) ? (
        <>
          <TextField label="Reason for exceptional check-in" value={exceptionReason} onChangeText={setExceptionReason} />
          <Button label={busy ? 'Requesting…' : 'Request exceptional check-in'} onPress={requestException} disabled={!session.online || busy || !exceptionReason.trim()} />
        </>
      ) : null}
      {checkedIn ? <Button label={busy ? 'Checking out…' : 'Check out'} onPress={checkOut} disabled={!session.online || busy} /> : null}
    </Card>
  );
}
