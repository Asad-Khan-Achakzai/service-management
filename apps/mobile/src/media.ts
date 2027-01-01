import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { api } from './api';
import { persistMediaFile, readFileBase64 } from './offline/files';
import { enqueueMedia, updateMedia } from './offline/outbox';

const MAX_BYTES = 900_000;

function estimateBytes(base64: string): number {
  return Math.ceil((base64.length * 3) / 4);
}

async function compressPhoto(sourceUri: string, label: string): Promise<{ uri: string; base64: string }> {
  let quality = 0.7;
  let width = 1280;
  let encoded = '';
  let uri = sourceUri;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const manipulated = await ImageManipulator.manipulateAsync(
      sourceUri,
      [{ resize: { width } }],
      { compress: quality, format: ImageManipulator.SaveFormat.JPEG, base64: true }
    );
    encoded = manipulated.base64 ?? '';
    uri = manipulated.uri;
    if (encoded && estimateBytes(encoded) <= MAX_BYTES) break;
    quality = Math.max(0.35, quality - 0.12);
    width = Math.max(720, width - 160);
  }
  if (!encoded || estimateBytes(encoded) > MAX_BYTES) {
    throw new Error(`The ${label} is still larger than 900 KB after compression. Take another photo.`);
  }
  const persisted = await persistMediaFile(uri, `${label}-${Date.now()}`);
  return { uri: persisted, base64: encoded };
}

export async function captureCompressedPhoto(): Promise<{ uri: string; base64: string }> {
  const camera = await ImagePicker.requestCameraPermissionsAsync();
  const picked = camera.status === 'granted'
    ? await ImagePicker.launchCameraAsync({ quality: 0.7, mediaTypes: ['images'] })
    : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('A photo is required');
  return compressPhoto(picked.assets[0].uri, 'photo');
}

export async function captureSelfie(): Promise<{ uri: string; base64: string }> {
  const camera = await ImagePicker.requestCameraPermissionsAsync();
  if (camera.status !== 'granted') {
    throw new Error('Camera permission is required to take a check-in selfie.');
  }
  const picked = await ImagePicker.launchCameraAsync({
    quality: 0.7,
    mediaTypes: ['images'],
    cameraType: ImagePicker.CameraType.front,
    allowsEditing: false
  });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('A selfie is required to check in.');
  return compressPhoto(picked.assets[0].uri, 'selfie');
}

export async function uploadPersistedPhoto(localUri: string, category: string, parentOpId?: string | null): Promise<string> {
  const media = await enqueueMedia({ parentOpId: parentOpId ?? null, category, localUri });
  const dataBase64 = await readFileBase64(localUri);
  const uploaded = await api<{ id: string }>('/files', {
    method: 'POST',
    body: { mime: 'image/jpeg', dataBase64, category }
  });
  await updateMedia(media.id, { attachmentId: uploaded.data.id, state: 'confirmed' });
  return uploaded.data.id;
}

export async function captureAndUpload(category: string): Promise<string> {
  const captured = await captureCompressedPhoto();
  return uploadPersistedPhoto(captured.uri, category);
}

export async function captureAndQueue(category: string, parentOpId?: string | null): Promise<{ localUri: string; mediaId: string }> {
  const captured = await captureCompressedPhoto();
  const media = await enqueueMedia({ parentOpId: parentOpId ?? null, category, localUri: captured.uri });
  return { localUri: captured.uri, mediaId: media.id };
}
