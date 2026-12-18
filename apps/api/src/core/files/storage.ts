import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { config } from '../../config/env';

export interface StoredObject {
  storageKey: string;
  size: number;
  checksum: string;
}

/** Storage adapter. Local disk in development; an S3-compatible adapter is added later. */
export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

class LocalDiskStorage implements StorageAdapter {
  private readonly root = resolve(config.uploadDir);

  private pathFor(key: string): string {
    // Keys are random and company-prefixed; never derived from user input.
    return join(this.root, key);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

export const storage: StorageAdapter = new LocalDiskStorage();

/** Build a random, company-prefixed storage key. */
export function newStorageKey(companyId: string, category: string): string {
  return `${companyId}/${category}/${randomUUID()}`;
}

export function checksumOf(data: Buffer): StoredObject['checksum'] {
  return createHash('sha256').update(data).digest('hex');
}
