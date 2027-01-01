import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig
} from '@aws-sdk/client-s3';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { config, r2Configured } from '../../config/env';
import { logger } from '../logger';

export interface ListedObject {
  key: string;
  lastModifiedMs: number;
}

let cachedClient: S3Client | null = null;

export function resolveR2Endpoint(): string {
  if (config.r2Endpoint) return config.r2Endpoint.replace(/\/$/, '');
  if (config.r2AccountId) return `https://${config.r2AccountId}.r2.cloudflarestorage.com`;
  return '';
}

export function getR2Client(): S3Client {
  if (!r2Configured()) {
    throw new Error('R2 storage is not configured');
  }
  if (!cachedClient) {
    const options: S3ClientConfig = {
      region: config.r2Region || 'auto',
      endpoint: resolveR2Endpoint(),
      credentials: {
        accessKeyId: config.r2AccessKeyId,
        secretAccessKey: config.r2SecretAccessKey
      },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED'
    };
    cachedClient = new S3Client(options);
  }
  return cachedClient;
}

export function setR2ClientForTest(client: S3Client | null): void {
  cachedClient = client;
}

function missingObject(err: unknown): boolean {
  const error = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return error.name === 'NotFound' || error.name === 'NoSuchKey' || error.Code === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404;
}

export async function r2Put(key: string, body: Buffer | Readable, contentLength?: number): Promise<void> {
  await getR2Client().send(
    new PutObjectCommand({
      Bucket: config.r2Bucket,
      Key: key,
      Body: body,
      ...(contentLength != null ? { ContentLength: contentLength } : {})
    })
  );
}

export async function r2PutFile(key: string, sourcePath: string): Promise<void> {
  const info = await stat(sourcePath);
  await r2Put(key, createReadStream(sourcePath), info.size);
}

export async function r2Head(key: string): Promise<{ size: number }> {
  const result = await getR2Client().send(
    new HeadObjectCommand({
      Bucket: config.r2Bucket,
      Key: key
    })
  );
  return { size: result.ContentLength ?? 0 };
}

export async function r2GetStream(key: string, range?: { start: number; end: number }): Promise<Readable> {
  const result = await getR2Client().send(
    new GetObjectCommand({
      Bucket: config.r2Bucket,
      Key: key,
      ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {})
    })
  );
  if (!result.Body) throw new Error('R2 object body is missing');
  return result.Body as Readable;
}

export async function r2GetBuffer(key: string): Promise<Buffer> {
  const stream = await r2GetStream(key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export async function r2Delete(key: string): Promise<void> {
  try {
    await getR2Client().send(
      new DeleteObjectCommand({
        Bucket: config.r2Bucket,
        Key: key
      })
    );
  } catch (err) {
    if (missingObject(err)) return;
    logger.error({ key, errName: (err as { name?: string }).name }, 'R2 delete failed');
    throw err;
  }
}

export async function r2List(prefix: string): Promise<ListedObject[]> {
  const files: ListedObject[] = [];
  let token: string | undefined;
  do {
    const page = await getR2Client().send(
      new ListObjectsV2Command({
        Bucket: config.r2Bucket,
        Prefix: prefix,
        ContinuationToken: token
      })
    );
    for (const item of page.Contents ?? []) {
      if (!item.Key) continue;
      files.push({
        key: item.Key,
        lastModifiedMs: item.LastModified ? item.LastModified.getTime() : 0
      });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return files;
}

export function isMissingR2Object(err: unknown): boolean {
  return missingObject(err);
}
