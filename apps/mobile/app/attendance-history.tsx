import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { api, newKey } from '../src/api';
import * as DocumentPicker from 'expo-document-picker';
import { persistMediaFile } from '../src/offline/files';
import { uploadIntakeFile } from '../src/upload';
import { useAppBack } from '../src/navigation/useAppBack';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen, TextField } from '../src/ui';
import { LocalDraftList } from '../src/LocalDraftList';

export default function AttendanceHistoryRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const timeZone = session.workspace?.timezone || session.workspace?.company?.timezone || 'Asia/Dubai';
  const history = useQuery({
    queryKey: ['driver-attendance'],
    queryFn: async () => (await api<Array<{ id: string; date: string; punctuality?: string; lifecycle?: string; lateMinutes?: number; earlyMinutes?: number; hoursStatus?: string; checkInAt?: string; checkOutAt?: string | null; timeZone?: string; shiftSnapshot?: { scheduledStartAt?: string } | null }>>('/driver/attendance')).data
  });

  function companyLocalIso(date: string, time: string, zone: string) {
    let utc = Date.parse(`${date}T${time}:00Z`);
    if (Number.isNaN(utc)) return null;
    for (let i = 0; i < 3; i++) {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).formatToParts(new Date(utc)).map(part => [part.type, part.value]));
      const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
      const wanted = Date.parse(`${date}T${time}:00Z`);
      utc += wanted - shown;
    }
    return new Date(utc).toISOString();
  }

  function formatCompanyTime(value?: string | null, zone?: string | null) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: zone || timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    } catch {
      return date.toISOString();
    }
  }
  const [correction, setCorrection] = useState({ sessionId: '', date: '', time: '', reason: '' });
  const [files, setFiles] = useState<{ localId: string; localUri: string; originalName: string }[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function submitCorrection() {
    setError('');
    setMessage('');
    try {
      const requestedCheckOutAt = companyLocalIso(correction.date, correction.time, timeZone);
      if (!requestedCheckOutAt) throw new Error('Choose a valid check-out date and time.');
      const attachmentIds = [];
      for (const file of files) {
        const uploaded = await uploadIntakeFile({ uri: file.localUri, clientUploadId: file.localId, kind: file.originalName.toLowerCase().endsWith('.pdf') ? 'document' : 'image', originalName: file.originalName, category: 'workforce' });
        attachmentIds.push(uploaded.id);
      }
      await api(`/attendance/${correction.sessionId}/corrections`, {
        method: 'POST',
        body: { requestedCheckOutAt, reason: correction.reason, attachmentIds }
      });
      setCorrection({ sessionId: '', date: '', time: '', reason: '' });
      setFiles([]);
      setMessage('Correction requested. Hours stay unconfirmed until a manager approves a real check-out time.');
      await history.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Correction request failed');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="My attendance" subtitle="Own shift history" onBack={goBack} />
        {history.isLoading ? <LoadingState /> : null}
        {history.error ? <ErrorState message={history.error instanceof Error ? history.error.message : 'Could not load history'} onRetry={() => history.refetch()} /> : null}
        {(history.data ?? []).length === 0 && !history.isLoading ? <EmptyState title="No attendance yet" /> : null}
        {(history.data ?? []).map(row => (
          <Card key={row.id}>
            <Text style={type.body}>{row.date} · {row.punctuality === 'early' ? 'Early' : row.punctuality === 'late' ? 'Late' : row.punctuality === 'on_time' ? 'On time' : row.punctuality || row.lifecycle}</Text>
            <Text style={type.meta}>Checked in {formatCompanyTime(row.checkInAt, row.timeZone)} · scheduled start {formatCompanyTime(row.shiftSnapshot?.scheduledStartAt, row.timeZone)} · {row.punctuality === 'early' ? `${row.earlyMinutes ?? 0} min before scheduled start` : `${row.lateMinutes ?? 0} min after scheduled start`}</Text>
            <Text style={type.meta}>Hours {row.hoursStatus === 'confirmed' ? 'Confirmed' : 'Unconfirmed'}</Text>
            {row.hoursStatus !== 'confirmed' ? <Button label="Request check-out correction" tone="secondary" onPress={() => setCorrection({ sessionId: row.id, date: row.date, time: '', reason: '' })} /> : null}
          </Card>
        ))}
        {correction.sessionId ? (
          <Card>
            <TextField label="Check-out date (YYYY-MM-DD)" value={correction.date} onChangeText={value => setCorrection({ ...correction, date: value })} />
            <TextField label="Check-out time (HH:MM)" value={correction.time} onChangeText={value => setCorrection({ ...correction, time: value })} />
            <TextField label="Reason" value={correction.reason} onChangeText={value => setCorrection({ ...correction, reason: value })} />
            <LocalDraftList items={files} onRemove={localId => setFiles(current => current.filter(item => item.localId !== localId))} />
            {files.length < 2 ? <Button label="Add optional attachment" tone="secondary" onPress={async () => {
              const picked = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], copyToCacheDirectory: true, multiple: false });
              if (picked.canceled || !picked.assets?.[0]?.uri) return;
              const asset = picked.assets[0];
              const localUri = await persistMediaFile(asset.uri, `correction-${Date.now()}`, (asset.name.split('.').pop() || 'pdf').toLowerCase());
              setFiles(current => [...current, { localId: newKey(), localUri, originalName: asset.name }]);
            }} /> : null}
            <Button label="Submit correction" disabled={!session.online || !correction.date || !correction.time || !correction.reason.trim()} onPress={submitCorrection} />
          </Card>
        ) : null}
        {message ? <Text style={type.body}>{message}</Text> : null}
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
      </Screen>
    </BootGate>
  );
}
