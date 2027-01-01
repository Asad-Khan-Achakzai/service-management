import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { Video, getVideoMetaData } from 'react-native-compressor';
import { ATTACHMENT_LIMITS, kindLimit, type AttachmentKind } from '@vsp/shared';
import { newKey } from '../api';
import { deleteMediaFile, fileSize, mediaBytesUsed, persistMediaFile } from '../offline/files';
import type { DraftAttachment } from './draft';

async function persistCleanup(uri: string): Promise<void> {
  await deleteMediaFile(uri).catch(() => undefined);
}

function remaining(attachments: DraftAttachment[], kind: AttachmentKind): string | null {
  const limit = kindLimit(kind);
  const count = attachments.filter(item => item.kind === kind).length;
  if (count >= limit.maxCount) return `You can attach at most ${limit.maxCount} ${kind} files.`;
  if (attachments.length >= ATTACHMENT_LIMITS.combinedCount) return 'A service can have at most 12 attachments.';
  const used = attachments.reduce((sum, item) => sum + item.byteSize, 0);
  if (used >= ATTACHMENT_LIMITS.combinedBytes) return 'Intake attachments cannot exceed 50 MB.';
  if (used >= ATTACHMENT_LIMITS.localDraftBytes) return 'This draft cannot hold more than 50 MB of media.';
  return null;
}

function assertFits(attachments: DraftAttachment[], extraBytes: number): void {
  const used = attachments.reduce((sum, item) => sum + item.byteSize, 0) + extraBytes;
  if (attachments.length + 1 > ATTACHMENT_LIMITS.combinedCount) throw new Error('A service can have at most 12 attachments.');
  if (used > ATTACHMENT_LIMITS.combinedBytes) throw new Error('Intake attachments cannot exceed 50 MB.');
  if (used > ATTACHMENT_LIMITS.localDraftBytes) throw new Error('This draft cannot hold more than 50 MB of media.');
}

function durationSeconds(value: number | null | undefined): number {
  if (!value) return 0;
  return value > 1000 ? value / 1000 : value;
}

async function assertDeviceCap(): Promise<void> {
  if ((await mediaBytesUsed()) >= ATTACHMENT_LIMITS.deviceMediaBytes) {
    throw new Error('Local media storage is full. Sync pending work or remove files before adding more.');
  }
}

async function compressJpeg(uri: string): Promise<{ uri: string; size: number }> {
  let quality = 0.7;
  let width = 1280;
  let next = uri;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const manipulated = await ImageManipulator.manipulateAsync(uri, [{ resize: { width } }], {
      compress: quality,
      format: ImageManipulator.SaveFormat.JPEG
    });
    next = manipulated.uri;
    const size = await fileSize(next);
    if (size > 0 && size <= ATTACHMENT_LIMITS.images.maxBytes) return { uri: next, size };
    quality = Math.max(0.35, quality - 0.12);
    width = Math.max(720, width - 160);
  }
  const size = await fileSize(next);
  if (size > ATTACHMENT_LIMITS.images.maxBytes) throw new Error('The photo is still larger than 900 KB after compression.');
  return { uri: next, size };
}

export async function addIntakePhoto(attachments: DraftAttachment[], source: 'camera' | 'library'): Promise<DraftAttachment> {
  const blocked = remaining(attachments, 'image');
  if (blocked) throw new Error(blocked);
  if (source === 'library') {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) throw new Error('Photo library permission is required to choose a photo.');
  } else {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Camera permission is required to take a photo.');
  }
  const picked = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ quality: 0.7, mediaTypes: ['images'] })
    : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('No photo was selected.');
  const compressed = await compressJpeg(picked.assets[0].uri);
  assertFits(attachments, compressed.size);
  await assertDeviceCap();
  const localUri = await persistMediaFile(compressed.uri, `intake-photo-${Date.now()}`, 'jpg');
  if ((await mediaBytesUsed()) > ATTACHMENT_LIMITS.deviceMediaBytes) {
    await persistCleanup(localUri);
    throw new Error('Local media storage is full. Sync pending work or remove files before adding more.');
  }
  return {
    localId: newKey(),
    kind: 'image',
    localUri,
    originalName: picked.assets[0].fileName || 'photo.jpg',
    mime: 'image/jpeg',
    byteSize: compressed.size,
    clientUploadId: newKey()
  };
}

export async function addIntakeVideo(attachments: DraftAttachment[], source: 'camera' | 'library'): Promise<DraftAttachment> {
  const blocked = remaining(attachments, 'video');
  if (blocked) throw new Error(blocked);
  if (source === 'library') {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) throw new Error('Photo library permission is required to choose a video.');
  } else {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Camera permission is required to record a video.');
  }
  const picked = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['videos'], videoMaxDuration: 60 })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'] });
  if (picked.canceled || !picked.assets[0]?.uri) throw new Error('No video was selected.');
  const asset = picked.assets[0];
  const durationMs = asset.duration ?? 0;
  if (durationSeconds(durationMs) > ATTACHMENT_LIMITS.videos.maxDurationSec) {
    throw new Error('Videos longer than 60 seconds cannot be attached.');
  }
  let uri = asset.uri;
  let size = await fileSize(uri);
  if (size > ATTACHMENT_LIMITS.videos.maxBytes) {
    uri = await Video.compress(uri, { compressionMethod: 'auto', maxSize: 1280 });
    size = await fileSize(uri);
    const meta = await getVideoMetaData(uri).catch(() => null);
    if (meta?.duration && durationSeconds(meta.duration) > ATTACHMENT_LIMITS.videos.maxDurationSec) {
      throw new Error('Videos longer than 60 seconds cannot be attached.');
    }
  }
  if (size > ATTACHMENT_LIMITS.videos.maxBytes) {
    throw new Error('The video is still larger than 20 MB. Record a shorter clip or pick a smaller file.');
  }
  assertFits(attachments, size);
  await assertDeviceCap();
  const localUri = await persistMediaFile(uri, `intake-video-${Date.now()}`, 'mp4');
  if ((await mediaBytesUsed()) > ATTACHMENT_LIMITS.deviceMediaBytes) {
    await persistCleanup(localUri);
    throw new Error('Local media storage is full. Sync pending work or remove files before adding more.');
  }
  const thumb = await VideoThumbnails.getThumbnailAsync(localUri, { time: 500 }).catch(() => null);
  return {
    localId: newKey(),
    kind: 'video',
    localUri,
    originalName: asset.fileName || 'video.mp4',
    mime: 'video/mp4',
    byteSize: size,
    durationMs: Math.round(durationSeconds(durationMs) * 1000),
    clientUploadId: newKey(),
    thumbnailUri: thumb?.uri ?? null
  };
}

export async function addIntakeDocument(attachments: DraftAttachment[]): Promise<DraftAttachment> {
  const blocked = remaining(attachments, 'document');
  if (blocked) throw new Error(blocked);
  const picked = await DocumentPicker.getDocumentAsync({
    type: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ],
    copyToCacheDirectory: true,
    multiple: false
  });
  if (picked.canceled || !picked.assets?.[0]?.uri) throw new Error('No document was selected.');
  const asset = picked.assets[0];
  const size = asset.size ?? (await fileSize(asset.uri));
  if (size > ATTACHMENT_LIMITS.documents.maxBytes) throw new Error('Documents cannot exceed 10 MB.');
  assertFits(attachments, size);
  await assertDeviceCap();
  const ext = (asset.name.split('.').pop() || 'pdf').toLowerCase();
  const localUri = await persistMediaFile(asset.uri, `intake-doc-${Date.now()}`, ext);
  if ((await mediaBytesUsed()) > ATTACHMENT_LIMITS.deviceMediaBytes) {
    await persistCleanup(localUri);
    throw new Error('Local media storage is full. Sync pending work or remove files before adding more.');
  }
  return {
    localId: newKey(),
    kind: 'document',
    localUri,
    originalName: asset.name,
    mime: asset.mimeType || 'application/pdf',
    byteSize: size,
    clientUploadId: newKey()
  };
}

export function traySummary(attachments: DraftAttachment[]): string {
  const used = attachments.reduce((sum, item) => sum + item.byteSize, 0);
  const remainingCount = Math.max(0, ATTACHMENT_LIMITS.combinedCount - attachments.length);
  const remainingMb = Math.max(0, (ATTACHMENT_LIMITS.combinedBytes - used) / (1024 * 1024));
  return `${attachments.length}/${ATTACHMENT_LIMITS.combinedCount} files · ${(used / (1024 * 1024)).toFixed(1)} / 50 MB · ${remainingCount} slots · ${remainingMb.toFixed(1)} MB left`;
}

export function canAddKind(attachments: DraftAttachment[], kind: AttachmentKind): string | null {
  return remaining(attachments, kind);
}
