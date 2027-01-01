import { useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { accessToken, api, apiBase } from './api';
import { colors, type } from './theme';
import { Button } from './ui';

export function initialsOf(name?: string | null): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map(part => part[0]?.toUpperCase() || '').join('');
}

export function EmployeeAvatar({ name, photoAttachmentId, size = 40 }: { name?: string | null; photoAttachmentId?: string | null; size?: number }) {
  const [uri, setUri] = useState<string | null>(null);
  const [headers, setHeaders] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    setUri(null);
    if (!photoAttachmentId) return undefined;
    accessToken().then(token => {
      if (cancelled || !token) return;
      setHeaders({ Authorization: `Bearer ${token}` });
      setUri(`${apiBase()}/files/${photoAttachmentId}`);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [photoAttachmentId]);

  if (uri) {
    return <Image source={{ uri, headers }} accessibilityLabel={name || 'Employee photo'} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.border }} />;
  }
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontWeight: '700' }}>{initialsOf(name)}</Text>
    </View>
  );
}

async function squarePhoto(source: 'camera' | 'library'): Promise<{ base64: string }> {
  if (source === 'camera') {
    const camera = await ImagePicker.requestCameraPermissionsAsync();
    if (camera.status !== 'granted') throw new Error('Camera permission is required to take a profile photo.');
  } else {
    const library = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (library.status !== 'granted') throw new Error('Photo library permission is required to choose a profile photo.');
  }
  const picked = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ quality: 0.8, mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1] })
    : await ImagePicker.launchImageLibraryAsync({ quality: 0.8, mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1] });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('A photo is required');
  const asset = picked.assets[0];
  const side = Math.min(asset.width || 512, asset.height || 512);
  const manipulated = await ImageManipulator.manipulateAsync(
    asset.uri,
    [
      { crop: { originX: Math.max(0, ((asset.width || side) - side) / 2), originY: Math.max(0, ((asset.height || side) - side) / 2), width: side, height: side } },
      { resize: { width: Math.min(512, side) } }
    ],
    { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG, base64: true }
  );
  if (!manipulated.base64) throw new Error('The photo could not be prepared.');
  return { base64: manipulated.base64 };
}

export function EmployeePhotoEditor({
  employeeId,
  name,
  photoAttachmentId,
  canEdit,
  onChanged
}: {
  employeeId?: string | null;
  name?: string | null;
  photoAttachmentId?: string | null;
  canEdit: boolean;
  onChanged?: (photoAttachmentId: string | null) => void;
}) {
  const [currentId, setCurrentId] = useState(photoAttachmentId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastSource, setLastSource] = useState<'camera' | 'library'>('library');

  useEffect(() => {
    setCurrentId(photoAttachmentId ?? null);
  }, [photoAttachmentId]);

  async function save(source: 'camera' | 'library' = lastSource) {
    setLastSource(source);
    setBusy(true);
    setError('');
    try {
      const photo = await squarePhoto(source);
      const uploaded = await api<{ id: string }>('/files', { method: 'POST', body: { mime: 'image/jpeg', dataBase64: photo.base64, category: 'profile' } });
      const path = employeeId ? `/employees/${employeeId}/photo` : '/me/photo';
      const saved = await api<{ photoAttachmentId: string }>(path, { method: 'POST', body: { attachmentId: uploaded.data.id } });
      setCurrentId(saved.data.photoAttachmentId);
      onChanged?.(saved.data.photoAttachmentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError('');
    try {
      const path = employeeId ? `/employees/${employeeId}/photo` : '/me/photo';
      await api(path, { method: 'DELETE' });
      setCurrentId(null);
      onChanged?.(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be removed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <EmployeeAvatar name={name} photoAttachmentId={currentId} size={64} />
        <Text style={type.section}>{name}</Text>
      </View>
      {canEdit ? <Button label={currentId ? 'Take replacement photo' : 'Take photo'} tone="secondary" onPress={() => save('camera')} disabled={busy} /> : null}
      {canEdit ? <Button label={currentId ? 'Choose replacement photo' : 'Choose from library'} tone="secondary" onPress={() => save('library')} disabled={busy} /> : null}
      {canEdit && currentId ? <Button label="Remove photo" tone="secondary" onPress={remove} disabled={busy} /> : null}
      {error ? <Text style={type.meta}>{error}</Text> : null}
      {error && canEdit ? <Button label="Retry" tone="secondary" onPress={() => save(lastSource)} disabled={busy} /> : null}
    </View>
  );
}
