import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { api } from '../api';
import { readGps } from '../location';
import { captureAndUpload } from '../media';
import { useSession } from '../session';
import { type } from '../theme';
import { Button, Card } from '../ui';

export function AttendanceCard() {
  const session = useSession();
  const workspace = session.workspace;
  const checkedIn = Boolean(workspace?.checkedIn);
  const requireSelfie = Boolean(workspace?.policies?.requireSelfie);
  const requireGps = Boolean(workspace?.policies?.requireGps);
  const [message, setMessage] = useState(checkedIn ? 'Checked in. Location sharing is active.' : 'Not checked in. Login does not start attendance.');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!checkedIn || !session.online) return;
    const timer = setInterval(() => {
      readGps(false).then(point => {
        if (!point) return;
        return api('/driver/heartbeat', { method: 'POST', body: { lat: point.lat, lng: point.lng, accuracy: point.accuracy } });
      }).catch(() => undefined);
    }, 30000);
    return () => clearInterval(timer);
  }, [checkedIn, session.online]);

  async function checkIn() {
    setBusy(true);
    setError('');
    try {
      const point = await readGps(requireGps);
      const selfieAttachmentId = requireSelfie ? await captureAndUpload('selfie') : undefined;
      await api('/driver/check-in', {
        method: 'POST',
        body: { ...(point ? { lat: point.lat, lng: point.lng, accuracy: point.accuracy } : {}), selfieAttachmentId }
      });
      setMessage('Checked in. Location sharing is active.');
      await session.refreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function checkOut() {
    setBusy(true);
    setError('');
    try {
      await api('/driver/check-out', { method: 'POST' });
      setMessage('Checked out. Location sharing stopped.');
      await session.refreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-out failed');
    } finally {
      setBusy(false);
    }
  }

  if (!workspace?.hasDriverProfile) return null;
  return (
    <Card>
      <Text style={type.section}>Attendance</Text>
      <Text style={type.body}>{message}</Text>
      {workspace.policies?.requireAttendance ? <Text style={type.meta}>This company requires attendance before a driver can be dispatched.</Text> : <Text style={type.meta}>Attendance is optional for this company.</Text>}
      {requireGps ? <Text style={type.meta}>A GPS fix is required at check-in.</Text> : null}
      {requireSelfie ? <Text style={type.meta}>A selfie is required at check-in.</Text> : null}
      {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
      {!checkedIn ? <Button label={busy ? 'Checking in…' : 'Check in'} onPress={checkIn} disabled={!session.online || busy} /> : <Button label={busy ? 'Checking out…' : 'Check out'} onPress={checkOut} disabled={!session.online || busy} />}
    </Card>
  );
}
