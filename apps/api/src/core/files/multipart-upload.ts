import { randomUUID } from 'node:crypto';
import { mkdir, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request } from 'express';
import multer from 'multer';
import { ATTACHMENT_LIMITS, INTAKE_ATTACHMENT_CATEGORY, MULTIPART_ATTACHMENT_CATEGORIES, RECORD_DOCUMENT_CATEGORY, EXPENSE_ATTACHMENT_CATEGORY, WORKFORCE_ATTACHMENT_CATEGORY } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../errors';
import { logger } from '../logger';
import { requireTenantContext } from '../db/tenant-context';
import { Attachment } from './attachment.model';
import { inspectIntakeUpload } from './inspect-upload';
import { newStorageKey, storage, tempUploadDir } from './storage';

const inFlightByUser = new Map<string, number>();
let inFlightProcess = 0;

function publicAttachment(row: { _id: unknown; mime: string; size: number; category: string; originalName?: string | null; kind?: string | null; checksum: string }) {
  return {
    id: String(row._id),
    mime: row.mime,
    size: row.size,
    category: row.category,
    originalName: row.originalName ?? null,
    kind: row.kind ?? null,
    checksum: row.checksum
  };
}

function sameImmutable(
  existing: { checksum: string; size: number; mime: string; category: string },
  incoming: { checksum: string; size: number; mime: string; category: string }
): boolean {
  return existing.checksum === incoming.checksum && existing.size === incoming.size && existing.mime === incoming.mime && existing.category === incoming.category;
}

async function cleanupTemp(path?: string): Promise<void> {
  if (!path) return;
  await unlink(path).catch(() => undefined);
}

export async function ensureTempDir(): Promise<string> {
  const dir = tempUploadDir();
  await mkdir(dir, { recursive: true });
  return dir;
}

export function intakeUploadParser() {
  const storageEngine = multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureTempDir().then(dir => cb(null, dir)).catch(err => cb(err as Error, ''));
    },
    filename: (_req, _file, cb) => cb(null, randomUUID())
  });
  return multer({
    storage: storageEngine,
    limits: { files: 1, fileSize: ATTACHMENT_LIMITS.multipartMaxBytes, fields: 8, fieldSize: 2048 },
    preservePath: false
  }).single('file');
}

export async function saveIntakeMultipart(who: string, req: Request): Promise<unknown> {
  const contentLength = Number(req.header('content-length') ?? 0);
  if (contentLength > 21 * 1024 * 1024) throw new AppError('VALIDATION', 'The upload is larger than 21 MB');

  if (inFlightProcess >= 4) throw new AppError('RATE_LIMITED', 'Too many uploads are in progress');
  const userCount = inFlightByUser.get(who) ?? 0;
  if (userCount >= 1) throw new AppError('RATE_LIMITED', 'An upload is already in progress');
  inFlightProcess += 1;
  inFlightByUser.set(who, userCount + 1);

  const file = req.file;
  try {
    if (!file) throw new AppError('VALIDATION', 'A file is required');
    const clientUploadId = String(req.body?.clientUploadId ?? '').trim();
    if (!clientUploadId) throw new AppError('VALIDATION', 'clientUploadId is required');
    const category = String(req.body?.category ?? INTAKE_ATTACHMENT_CATEGORY);
    if (!(MULTIPART_ATTACHMENT_CATEGORIES as readonly string[]).includes(category)) {
      throw new AppError('VALIDATION', 'This upload category is not allowed');
    }
    const declaredKind = typeof req.body?.kind === 'string' ? req.body.kind : undefined;
    const originalName = file.originalname || 'upload';
    const durationMs = req.body?.durationMs != null && req.body.durationMs !== '' ? Number(req.body.durationMs) : null;

    const inspected = await inspectIntakeUpload(file.path, originalName, declaredKind, durationMs);
    if (category !== INTAKE_ATTACHMENT_CATEGORY && inspected.kind !== 'image' && inspected.kind !== 'document') {
      throw new AppError('VALIDATION', 'This category accepts a photo or document only');
    }
    if ((category === RECORD_DOCUMENT_CATEGORY || category === EXPENSE_ATTACHMENT_CATEGORY || category === WORKFORCE_ATTACHMENT_CATEGORY) && inspected.kind === 'video') {
      throw new AppError('VALIDATION', 'This category accepts a photo or document only');
    }
    const existing = await Attachment.findOne({ uploadedBy: who, clientUploadId });
    if (existing) {
      if (!sameImmutable(existing, { ...inspected, category })) {
        throw new AppError('CLIENT_UPLOAD_MISMATCH', 'This upload id was already used with different file content');
      }
      return publicAttachment(existing);
    }

    const ctx = requireTenantContext();
    const storageKey = newStorageKey(String(ctx.companyId), category);
    await storage.putFile(storageKey, file.path);
    try {
      const created = await Attachment.create({
        storageKey,
        mime: inspected.mime,
        size: inspected.size,
        checksum: inspected.checksum,
        uploadedBy: who,
        ownerType: null,
        ownerId: null,
        category,
        sensitive: false,
        clientUploadId,
        originalName,
        kind: inspected.kind,
        durationMs: durationMs != null && Number.isFinite(durationMs) ? durationMs : null
      });
      return publicAttachment(created);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const winner = await Attachment.findOne({ uploadedBy: who, clientUploadId });
        await storage.delete(storageKey).catch(deleteErr => {
          logger.warn({ err: deleteErr, storageKey }, 'failed to roll back uploaded object');
        });
        if (!winner) throw err;
        if (!sameImmutable(winner, { ...inspected, category })) {
          throw new AppError('CLIENT_UPLOAD_MISMATCH', 'This upload id was already used with different file content');
        }
        return publicAttachment(winner);
      }
      await storage.delete(storageKey).catch(deleteErr => {
        logger.warn({ err: deleteErr, storageKey }, 'failed to roll back uploaded object');
      });
      throw err;
    }
  } catch (err) {
    logger.warn({ err, who, category: req.body?.category }, 'multipart upload failed');
    throw err;
  } finally {
    await cleanupTemp(file?.path);
    inFlightProcess = Math.max(0, inFlightProcess - 1);
    const next = (inFlightByUser.get(who) ?? 1) - 1;
    if (next <= 0) inFlightByUser.delete(who);
    else inFlightByUser.set(who, next);
  }
}

export async function discardUnownedUpload(who: string, id: string): Promise<void> {
  const row = await Attachment.findOneAndDelete({ _id: id, uploadedBy: who, ownerId: null });
  if (!row) throw AppError.notFound();
  await storage.delete(row.storageKey).catch(err => {
    logger.warn({ err, attachmentId: id, storageKey: row.storageKey }, 'attachment delete failed');
    throw err;
  });
}

export async function cleanupTempUploads(): Promise<void> {
  const dir = tempUploadDir();
  const fs = await import('node:fs/promises');
  const entries = await fs.readdir(dir).catch(() => []);
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const name of entries) {
    const path = join(dir, name);
    const info = await fs.stat(path).catch(() => null);
    if (info && info.mtimeMs < cutoff) await rm(path, { force: true });
  }
}
