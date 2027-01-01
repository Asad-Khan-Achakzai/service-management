import type { Request, Response } from 'express';
import type { Readable } from 'node:stream';
import { AppError } from '../errors';
import { Attachment } from './attachment.model';
import { storage } from './storage';
import { canReadAttachment } from './media-access';
import { logger } from '../logger';

export interface AuthorizedFile {
  id: string;
  mime: string;
  size: number;
  storageKey: string;
  originalName: string | null;
  kind: string | null;
  category: string;
  sensitive: boolean;
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | 'multiple' | null {
  if (!header) return null;
  if (!header.startsWith('bytes=')) return 'unsatisfiable';
  const spec = header.slice(6).trim();
  if (!spec || spec.includes(',')) return spec.includes(',') ? 'multiple' : 'unsatisfiable';
  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1));
    if (!Number.isInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    if (size === 0) return 'unsatisfiable';
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const [startRaw, endRaw] = spec.split('-');
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) return 'unsatisfiable';
  if (start >= size) return 'unsatisfiable';
  const end = endRaw === undefined || endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isInteger(end) || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

function disposition(file: AuthorizedFile): string {
  const inline = file.kind === 'image' || file.kind === 'audio' || file.kind === 'video' || file.mime.startsWith('image/') || file.mime.startsWith('audio/') || file.mime.startsWith('video/');
  const name = (file.originalName || 'file').replace(/["\r\n]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${name}"`;
}

export async function authorizeFileRead(
  who: string,
  id: string,
  permissions: Set<string>,
  supportReadOnly = false
): Promise<AuthorizedFile> {
  const row = await Attachment.findById(id);
  if (!row) throw AppError.notFound();
  const allowed = await canReadAttachment(who, row, permissions, supportReadOnly);
  if (!allowed) throw AppError.notFound();
  let info: { size: number };
  try {
    info = await storage.stat(row.storageKey);
  } catch (err) {
    logger.warn({ err, attachmentId: id, storageKey: row.storageKey }, 'attachment bytes missing');
    throw AppError.notFound();
  }
  return {
    id: String(row._id),
    mime: row.mime,
    size: info.size,
    storageKey: row.storageKey,
    originalName: row.originalName ?? null,
    kind: row.kind ?? null,
    category: row.category,
    sensitive: row.sensitive
  };
}

export async function streamAuthorizedFile(req: Request, res: Response, file: AuthorizedFile): Promise<void> {
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', file.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', disposition(file));
  res.setHeader('Cache-Control', 'private, no-store');

  const range = parseRange(req.header('range'), file.size);
  if (range === 'multiple' || range === 'unsatisfiable') {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${file.size}`);
    res.end();
    return;
  }

  const start = range ? range.start : 0;
  const end = range ? range.end : Math.max(0, file.size - 1);
  const length = file.size === 0 ? 0 : end - start + 1;
  let stream: Readable | null = null;
  if (file.size > 0) {
    try {
      stream = await storage.createReadStream(file.storageKey, range ?? undefined);
    } catch (err) {
      logger.warn({ err, attachmentId: file.id, storageKey: file.storageKey }, 'attachment stream failed');
      throw AppError.notFound();
    }
  }
  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
  } else {
    res.status(200);
  }
  res.setHeader('Content-Length', String(length));
  if (!stream) {
    res.end();
    return;
  }
  const body = stream;
  await new Promise<void>((resolve, reject) => {
    body.on('error', err => {
      logger.warn({ err, attachmentId: file.id, storageKey: file.storageKey }, 'attachment stream error');
      body.destroy();
      if (!res.headersSent) reject(err);
      else {
        res.end();
        resolve();
      }
    });
    res.on('close', () => {
      body.destroy();
      resolve();
    });
    body.pipe(res);
    body.on('end', resolve);
  });
}
