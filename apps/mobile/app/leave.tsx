import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { api, newKey } from '../src/api';
import { useAppBack } from '../src/navigation/useAppBack';
import { persistMediaFile } from '../src/offline/files';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { IntakeAttachmentList } from '../src/notes/NotesView';
import { LocalDraftList } from '../src/LocalDraftList';
import { uploadIntakeFile } from '../src/upload';
import { Button, Card, Header, Screen, TextField } from '../src/ui';

export default function LeaveRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const [typeValue, setTypeValue] = useState('annual');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState<{ localId: string; localUri: string; originalName: string }[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const mine = useQuery({
    queryKey: ['leave-mine'],
    queryFn: async () => (await api<Array<{ id: string; type: string; from: string; to: string; status: string; reason?: string | null; attachments?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[] }>>('/leave/mine')).data
  });

  async function addFile() {
    if (files.length >= 2) return;
    const picked = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], copyToCacheDirectory: true, multiple: false });
    if (picked.canceled || !picked.assets?.[0]?.uri) return;
    const asset = picked.assets[0];
    const localUri = await persistMediaFile(asset.uri, `leave-${Date.now()}`, (asset.name.split('.').pop() || 'pdf').toLowerCase());
    setFiles(current => [...current, { localId: newKey(), localUri, originalName: asset.name }]);
  }

  async function submit() {
    setError('');
    setMessage('');
    try {
      const attachmentIds = [];
      for (const file of files) {
        const uploaded = await uploadIntakeFile({ uri: file.localUri, clientUploadId: file.localId, kind: file.originalName.toLowerCase().endsWith('.pdf') ? 'document' : 'image', originalName: file.originalName, category: 'workforce' });
        attachmentIds.push(uploaded.id);
      }
      await api('/leave', { method: 'POST', body: { type: typeValue, from, to, reason: reason || undefined, attachmentIds } });
      setFiles([]);
      setMessage('Leave request submitted.');
      await mine.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Leave request failed');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Request leave" subtitle="Leave stays online. Your requests are listed below." onBack={goBack} />
        <TextField label="Type" value={typeValue} onChangeText={setTypeValue} />
        <TextField label="From (YYYY-MM-DD)" value={from} onChangeText={setFrom} />
        <TextField label="To (YYYY-MM-DD)" value={to} onChangeText={setTo} />
        <TextField label="Reason" value={reason} onChangeText={setReason} />
        <LocalDraftList items={files} onRemove={localId => setFiles(current => current.filter(item => item.localId !== localId))} />
        {files.length < 2 ? <Button label="Add optional attachment" tone="secondary" onPress={() => { addFile().catch(err => setError(err instanceof Error ? err.message : 'The file could not be added.')); }} /> : null}
        <Button label="Submit request" disabled={!session.online} onPress={submit} />
        {message ? <Text style={type.body}>{message}</Text> : null}
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
        {(mine.data ?? []).map(row => (
          <Card key={row.id}>
            <Text style={type.body}>{row.type} · {row.from} to {row.to}</Text>
            <Text style={type.meta}>{row.status}{row.reason ? ` · ${row.reason}` : ''}</Text>
            <IntakeAttachmentList attachments={row.attachments} title="Leave attachments" />
          </Card>
        ))}
      </Screen>
    </BootGate>
  );
}
