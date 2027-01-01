import { ATTACHMENT_LIMITS, INTAKE_ATTACHMENT_CATEGORY } from '@vsp/shared';
import { requireTenantContext } from '../db/tenant-context';
import { logger } from '../logger';
import { Attachment } from './attachment.model';
import { attachmentIsReferenced } from './media-refs';
import { cleanupTempUploads } from './multipart-upload';
import { storage } from './storage';

export async function cleanupUnownedUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - ATTACHMENT_LIMITS.unownedRetentionDays * 24 * 60 * 60 * 1000);
  const rows = await Attachment.find({ ownerId: null, createdAt: { $lt: cutoff } }).limit(500);
  let removed = 0;
  let kept = 0;
  for (const row of rows) {
    if (await attachmentIsReferenced(String(row._id))) {
      kept += 1;
      continue;
    }
    const deleted = await Attachment.findOneAndDelete({ _id: row._id, ownerId: null });
    if (!deleted) {
      kept += 1;
      continue;
    }
    await storage.delete(deleted.storageKey).catch(err => {
      logger.warn({ err, storageKey: deleted.storageKey }, 'unowned attachment object delete failed');
    });
    removed += 1;
  }
  logger.info({ removed, kept, scanned: rows.length }, 'unowned attachment cleanup finished');
  return removed;
}

export async function cleanupUnownedIntakeUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - ATTACHMENT_LIMITS.unownedRetentionDays * 24 * 60 * 60 * 1000);
  const rows = await Attachment.find({
    category: INTAKE_ATTACHMENT_CATEGORY,
    ownerId: null,
    createdAt: { $lt: cutoff }
  }).limit(500);
  let removed = 0;
  for (const row of rows) {
    if (await attachmentIsReferenced(String(row._id))) continue;
    const deleted = await Attachment.findOneAndDelete({ _id: row._id, ownerId: null, category: INTAKE_ATTACHMENT_CATEGORY });
    if (!deleted) continue;
    await storage.delete(deleted.storageKey).catch(err => {
      logger.warn({ err, storageKey: deleted.storageKey }, 'unowned intake object delete failed');
    });
    removed += 1;
  }
  return removed;
}

const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

export async function cleanupOrphanStorageObjects(): Promise<number> {
  const companyId = String(requireTenantContext().companyId);
  const cutoff = Date.now() - ORPHAN_GRACE_MS;
  let files;
  try {
    files = await storage.list(`${companyId}/`);
  } catch (err) {
    logger.warn({ err, companyId }, 'orphan storage listing failed');
    return 0;
  }
  let removed = 0;
  for (const file of files) {
    if (!file.key.startsWith(`${companyId}/`)) continue;
    if (file.lastModifiedMs >= cutoff) continue;
    let row;
    try {
      row = await Attachment.findOne({ storageKey: file.key }).select('_id');
    } catch (err) {
      logger.warn({ err, storageKey: file.key }, 'orphan storage verification failed');
      continue;
    }
    if (row) continue;
    try {
      await storage.delete(file.key);
      removed += 1;
    } catch (err) {
      logger.warn({ err, storageKey: file.key }, 'orphan storage delete failed');
    }
  }
  logger.info({ removed }, 'orphan storage cleanup finished');
  return removed;
}

export async function companyStorageUsage(): Promise<{ fileCount: number; totalBytes: number }> {
  const [row] = await Attachment.aggregate<{ fileCount: number; totalBytes: number }>([
    { $group: { _id: null, fileCount: { $sum: 1 }, totalBytes: { $sum: '$size' } } }
  ]);
  return { fileCount: row?.fileCount ?? 0, totalBytes: row?.totalBytes ?? 0 };
}

export async function runFileCleanup(): Promise<void> {
  await cleanupTempUploads();
  await cleanupUnownedUploads();
  await cleanupOrphanStorageObjects();
}
