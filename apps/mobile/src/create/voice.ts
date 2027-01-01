import * as FileSystem from 'expo-file-system/legacy';
import { createAudioPlayer } from 'expo-audio';
import { ATTACHMENT_LIMITS } from '@vsp/shared';
import { resolveMediaUri } from '../offline/files';
import { enablePlaybackMode } from '../audioMode';

function decodeBase64(value: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = value.replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i] ?? 'A');
    const b = chars.indexOf(clean[i + 1] ?? 'A');
    const c = chars.indexOf(clean[i + 2] ?? 'A');
    const d = chars.indexOf(clean[i + 3] ?? 'A');
    bytes.push((a << 2) | (b >> 4));
    if (clean[i + 2] !== '=') bytes.push(((b & 15) << 4) | (c >> 2));
    if (clean[i + 3] !== '=') bytes.push(((c & 3) << 6) | d);
  }
  return Uint8Array.from(bytes);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

function readU32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

function readU64(bytes: Uint8Array, offset: number): number {
  const high = readU32(bytes, offset);
  const low = readU32(bytes, offset + 4);
  return high * 2 ** 32 + low;
}

export function inspectMpeg4Audio(bytes: Uint8Array): { ok: boolean; reason?: string } {
  if (bytes.length < 12) return { ok: false, reason: 'This recording is incomplete or damaged. Record it again.' };
  let offset = 0;
  let sawFtyp = false;
  let sawMoov = false;
  while (offset + 8 <= bytes.length) {
    let size = readU32(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) break;
      size = readU64(bytes, offset + 8);
      header = 16;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (type === 'ftyp') sawFtyp = true;
    if (type === 'moov') sawMoov = true;
    if (size < header || offset + size > bytes.length) break;
    offset += size;
  }
  if (!sawFtyp || !sawMoov) return { ok: false, reason: 'This recording is incomplete or damaged. Record it again.' };
  return { ok: true };
}

async function probePlayback(uri: string): Promise<{ ok: boolean; durationMs: number }> {
  const player = createAudioPlayer(uri);
  try {
    const started = Date.now();
    while (!player.isLoaded && Date.now() - started < 4000) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const duration = player.duration;
    if (!player.isLoaded || !Number.isFinite(duration) || duration <= 0) {
      return { ok: false, durationMs: 0 };
    }
    if (duration > ATTACHMENT_LIMITS.voice.maxDurationSec) {
      return { ok: false, durationMs: Math.round(duration * 1000) };
    }
    await enablePlaybackMode();
    player.play();
    await new Promise(resolve => setTimeout(resolve, 180));
    const playable = player.playing || player.currentTime > 0;
    player.pause();
    return { ok: playable, durationMs: Math.round(duration * 1000) };
  } catch {
    return { ok: false, durationMs: 0 };
  } finally {
    player.remove();
  }
}

export async function validateVoiceFile(uri: string): Promise<{ ok: boolean; size: number; durationMs?: number; reason?: string }> {
  uri = resolveMediaUri(uri);
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || !('size' in info) || !info.size) {
    return { ok: false, size: 0, reason: 'This recording is incomplete or damaged. Record it again.' };
  }
  if (info.size > ATTACHMENT_LIMITS.voice.maxBytes) {
    return { ok: false, size: info.size, reason: 'The voice note is larger than 5 MB.' };
  }
  const encoded = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const inspected = inspectMpeg4Audio(decodeBase64(encoded));
  if (!inspected.ok) return { ok: false, size: info.size, reason: inspected.reason };
  const playback = await probePlayback(uri);
  if (!playback.ok) {
    return {
      ok: false,
      size: info.size,
      durationMs: playback.durationMs,
      reason: playback.durationMs > ATTACHMENT_LIMITS.voice.maxDurationSec * 1000
        ? 'Voice notes cannot exceed 3 minutes.'
        : 'This recording is incomplete or damaged. Record it again.'
    };
  }
  return { ok: true, size: info.size, durationMs: playback.durationMs };
}
