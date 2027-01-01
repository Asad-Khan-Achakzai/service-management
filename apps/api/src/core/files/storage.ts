import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { config } from '../../config/env';
import {
  isMissingR2Object,
  r2Delete,
  r2GetBuffer,
  r2GetStream,
  r2Head,
  r2List,
  r2Put,
  r2PutFile,
  type ListedObject
} from './r2-client';

export interface StoredObject {
  storageKey: string;
  size: number;
  checksum: string;
}

/** Storage adapter. Local disk in development and tests; R2 in production. */
export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<void>;
  putFile(key: string, sourcePath: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  stat(key: string): Promise<{ size: number }>;
  createReadStream(key: string, range?: { start: number; end: number }): Promise<Readable>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<ListedObject[]>;
}

class LocalDiskStorage implements StorageAdapter {
  private readonly root = resolve(config.uploadDir);

  pathFor(key: string): string {
    return join(this.root, key);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async putFile(key: string, sourcePath: string): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await copyFile(sourcePath, path);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async stat(key: string): Promise<{ size: number }> {
    const info = await stat(this.pathFor(key));
    return { size: info.size };
  }

  async createReadStream(key: string, range?: { start: number; end: number }): Promise<Readable> {
    return createReadStream(this.pathFor(key), range);
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async list(prefix: string): Promise<ListedObject[]> {
    return walkLocal(this.root, prefix);
  }
}

function missingObjectError(): NodeJS.ErrnoException {
  const missing = new Error('Not found') as NodeJS.ErrnoException;
  missing.code = 'ENOENT';
  return missing;
}

class R2Storage implements StorageAdapter {
  async put(key: string, data: Buffer): Promise<void> {
    await r2Put(key, data, data.byteLength);
  }

  async putFile(key: string, sourcePath: string): Promise<void> {
    await r2PutFile(key, sourcePath);
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await r2GetBuffer(key);
    } catch (err) {
      if (isMissingR2Object(err)) throw missingObjectError();
      throw err;
    }
  }

  async stat(key: string): Promise<{ size: number }> {
    try {
      return await r2Head(key);
    } catch (err) {
      if (isMissingR2Object(err)) throw missingObjectError();
      throw err;
    }
  }

  async createReadStream(key: string, range?: { start: number; end: number }): Promise<Readable> {
    try {
      return await r2GetStream(key, range);
    } catch (err) {
      if (isMissingR2Object(err)) throw missingObjectError();
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await r2Delete(key);
  }

  async list(prefix: string): Promise<ListedObject[]> {
    return r2List(prefix);
  }
}

async function walkLocal(dir: string, prefix: string, current = ''): Promise<ListedObject[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: ListedObject[] = [];
  for (const entry of entries) {
    const rel = current ? `${current}/${entry.name}` : entry.name;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tmp' && !current) continue;
      files.push(...(await walkLocal(path, prefix, rel)));
      continue;
    }
    if (prefix && !rel.startsWith(prefix)) continue;
    const info = await stat(path).catch(() => null);
    if (info) files.push({ key: rel, lastModifiedMs: info.mtimeMs });
  }
  return files;
}

function createStorage(): StorageAdapter {
  if (config.mediaStorageProvider === 'r2') return new R2Storage();
  if (config.isProduction) {
    throw new Error('Production requires MEDIA_STORAGE_PROVIDER=r2');
  }
  return new LocalDiskStorage();
}

export const storage: StorageAdapter = createStorage();

export function uploadRoot(): string {
  return resolve(config.uploadDir);
}

export function tempUploadDir(): string {
  return join(uploadRoot(), 'tmp');
}

/** Build a random, company-prefixed storage key. */
export function newStorageKey(companyId: string, category: string): string {
  return `${companyId}/${category}/${randomUUID()}`;
}

export function checksumOf(data: Buffer): StoredObject['checksum'] {
  return createHash('sha256').update(data).digest('hex');
}
