import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { ATTACHMENT_LIMITS } from '@vsp/shared';

const ROOT = `${FileSystem.documentDirectory ?? ''}vsp-media/`;

export function resolveMediaUri(uri: string): string {
  if (!uri) return uri;
  const marker = '/vsp-media/';
  const index = uri.lastIndexOf(marker);
  if (index < 0) return uri;
  const name = uri.slice(index + marker.length).split('?')[0];
  if (!name || name.includes('/')) return uri;
  return `${ROOT}${name}`;
}

export async function persistMediaFile(sourceUri: string, name: string, extension = 'jpg'): Promise<string> {
  await FileSystem.makeDirectoryAsync(ROOT, { intermediates: true });
  const dest = `${ROOT}${name}.${extension.replace(/^\./, '')}`;
  await FileSystem.copyAsync({ from: sourceUri, to: dest });
  return dest;
}

export async function readFileBase64(uri: string): Promise<string> {
  return FileSystem.readAsStringAsync(resolveMediaUri(uri), { encoding: FileSystem.EncodingType.Base64 });
}

function toFileUri(uri: string): string {
  if (!uri) return uri;
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return uri;
  if (uri.startsWith('/')) return `file://${uri}`;
  return uri;
}

async function fileExists(uri: string): Promise<boolean> {
  const info = await FileSystem.getInfoAsync(uri).catch(() => ({ exists: false as const }));
  return Boolean(info.exists);
}

async function deleteWithFileApi(uri: string): Promise<boolean> {
  try {
    const file = new File(toFileUri(uri));
    try {
      file.delete();
    } catch {
      // Missing files throw here; permission failures fall through to the existence check.
    }
    return !(await fileExists(uri));
  } catch {
    return false;
  }
}

export async function deleteMediaFile(uri: string): Promise<void> {
  if (!uri) return;
  const target = resolveMediaUri(uri);
  const candidates = target === uri ? [target] : [target, uri];
  let lastError: unknown;
  for (const candidate of candidates) {
    if (!(await fileExists(candidate))) continue;
    if (await deleteWithFileApi(candidate)) return;
    try {
      await FileSystem.deleteAsync(candidate, { idempotent: true });
      if (!(await fileExists(candidate))) return;
    } catch (err) {
      lastError = err;
    }
  }
  if (!(await fileExists(target)) && !(await fileExists(uri))) return;
  throw lastError instanceof Error ? lastError : new Error('The attachment file could not be deleted.');
}

export const MEDIA_CAP_BYTES = ATTACHMENT_LIMITS.deviceMediaBytes;

export async function mediaBytesUsed(): Promise<number> {
  const info = await FileSystem.getInfoAsync(ROOT);
  if (!info.exists) return 0;
  const listed = await FileSystem.readDirectoryAsync(ROOT);
  let total = 0;
  for (const name of listed) {
    const file = await FileSystem.getInfoAsync(`${ROOT}${name}`);
    if (file.exists && 'size' in file) total += file.size ?? 0;
  }
  return total;
}

export async function fileSize(uri: string): Promise<number> {
  const info = await FileSystem.getInfoAsync(resolveMediaUri(uri));
  return info.exists && 'size' in info ? info.size ?? 0 : 0;
}

export function mediaRoot(): string {
  return ROOT;
}
