import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client
} from '@aws-sdk/client-s3';
import { config } from '../src/config/env';
import {
  isMissingR2Object,
  r2Delete,
  r2GetStream,
  r2Head,
  r2List,
  r2Put,
  setR2ClientForTest
} from '../src/core/files/r2-client';

interface Stored {
  body: Buffer;
  lastModified: Date;
}

function mockClient(store: Map<string, Stored>): S3Client {
  return {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const key = String(command.input.Key ?? '');
      if (command instanceof PutObjectCommand || command.constructor.name === 'PutObjectCommand') {
        const body = command.input.Body;
        const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
        store.set(key, { body: buffer, lastModified: new Date() });
        return {};
      }
      if (command instanceof HeadObjectCommand || command.constructor.name === 'HeadObjectCommand') {
        const row = store.get(key);
        if (!row) {
          const err = Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
          throw err;
        }
        return { ContentLength: row.body.length };
      }
      if (command instanceof GetObjectCommand || command.constructor.name === 'GetObjectCommand') {
        const row = store.get(key);
        if (!row) {
          const err = Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', Code: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
          throw err;
        }
        const range = typeof command.input.Range === 'string' ? command.input.Range : '';
        let bytes = row.body;
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (match) bytes = row.body.subarray(Number(match[1]), Number(match[2]) + 1);
        return { Body: Readable.from(bytes) };
      }
      if (command instanceof DeleteObjectCommand || command.constructor.name === 'DeleteObjectCommand') {
        store.delete(key);
        return {};
      }
      if (command instanceof ListObjectsV2Command || command.constructor.name === 'ListObjectsV2Command') {
        const prefix = String(command.input.Prefix ?? '');
        return {
          Contents: [...store.entries()]
            .filter(([itemKey]) => itemKey.startsWith(prefix))
            .map(([itemKey, row]) => ({ Key: itemKey, LastModified: row.lastModified })),
          IsTruncated: false
        };
      }
      throw new Error(`unexpected command ${command.constructor.name}`);
    }
  } as unknown as S3Client;
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('R2 client', () => {
  const previous = {
    r2AccountId: config.r2AccountId,
    r2Endpoint: config.r2Endpoint,
    r2AccessKeyId: config.r2AccessKeyId,
    r2SecretAccessKey: config.r2SecretAccessKey,
    r2Bucket: config.r2Bucket
  };

  afterEach(() => {
    setR2ClientForTest(null);
    Object.assign(config, previous);
  });

  function configure(): Map<string, Stored> {
    config.r2AccountId = 'acct';
    config.r2Endpoint = 'https://example.r2.cloudflarestorage.com';
    config.r2AccessKeyId = 'key';
    config.r2SecretAccessKey = 'secret';
    config.r2Bucket = 'vps';
    const store = new Map<string, Stored>();
    setR2ClientForTest(mockClient(store));
    return store;
  }

  it('puts, heads, ranges, lists, and deletes an object', async () => {
    configure();
    await r2Put('co/general/one', Buffer.from('abcdef'), 6);
    expect(await r2Head('co/general/one')).toEqual({ size: 6 });
    expect((await readAll(await r2GetStream('co/general/one', { start: 1, end: 3 }))).toString()).toBe('bcd');
    expect(await r2List('co/')).toEqual([expect.objectContaining({ key: 'co/general/one' })]);
    await r2Delete('co/general/one');
    await expect(r2Head('co/general/one')).rejects.toSatisfy(isMissingR2Object);
  });

  it('treats a missing delete as success', async () => {
    configure();
    await expect(r2Delete('missing')).resolves.toBeUndefined();
  });
});
