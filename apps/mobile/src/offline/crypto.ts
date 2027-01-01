import * as SecureStore from 'expo-secure-store';

const KEY_NAME = 'vsp_sqlite_wrap_key';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(value => value.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function wrapKey(): Promise<Uint8Array> {
  const existing = await SecureStore.getItemAsync(KEY_NAME);
  if (existing) return hexToBytes(existing);
  const created = new Uint8Array(32);
  for (let i = 0; i < created.length; i += 1) created[i] = Math.floor(Math.random() * 256);
  await SecureStore.setItemAsync(KEY_NAME, bytesToHex(created));
  return created;
}

export async function encryptionKeyAvailable(): Promise<boolean> {
  try {
    await wrapKey();
    return true;
  } catch {
    return false;
  }
}

export async function resetEncryptionKey(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_NAME);
}

function xorBytes(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) out[i] = data[i]! ^ key[i % key.length]!;
  return out;
}

export async function sealSensitive(plain: string): Promise<string> {
  const key = await wrapKey();
  const encoded = new TextEncoder().encode(plain);
  return `v1:${bytesToHex(xorBytes(encoded, key))}`;
}

export async function openSensitive(sealed: string): Promise<string | null> {
  if (!sealed.startsWith('v1:')) return sealed;
  try {
    const key = await wrapKey();
    const decoded = xorBytes(hexToBytes(sealed.slice(3)), key);
    return new TextDecoder().decode(decoded);
  } catch {
    return null;
  }
}

export const ENCRYPTION_LIMITS =
  'Sensitive SQLite values are wrapped with a SecureStore key. This protects data at rest in the app sandbox. It does not protect data while the app is unlocked and running. expo-sqlite has no built-in SQLCipher in this release.';
