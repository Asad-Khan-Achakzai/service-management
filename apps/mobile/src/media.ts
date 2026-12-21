import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { api } from './api';

const MAX_BYTES = 900_000;

function estimateBytes(base64: string): number {
  return Math.ceil((base64.length * 3) / 4);
}

export async function captureAndUpload(category: string): Promise<string> {
  const camera = await ImagePicker.requestCameraPermissionsAsync();
  const picked = camera.status === 'granted'
    ? await ImagePicker.launchCameraAsync({ quality: 0.7, mediaTypes: ['images'] })
    : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('A photo is required');
  let quality = 0.7;
  let width = 1280;
  let encoded = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const manipulated = await ImageManipulator.manipulateAsync(
      picked.assets[0].uri,
      [{ resize: { width } }],
      { compress: quality, format: ImageManipulator.SaveFormat.JPEG, base64: true }
    );
    encoded = manipulated.base64 ?? '';
    if (encoded && estimateBytes(encoded) <= MAX_BYTES) break;
    quality = Math.max(0.35, quality - 0.12);
    width = Math.max(720, width - 160);
  }
  if (!encoded || estimateBytes(encoded) > MAX_BYTES) {
    throw new Error('The photo is still larger than 900 KB after compression. Take another photo.');
  }
  const uploaded = await api<{ id: string }>('/files', {
    method: 'POST',
    body: { mime: 'image/jpeg', dataBase64: encoded, category }
  });
  return uploaded.data.id;
}
