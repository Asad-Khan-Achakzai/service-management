import type { ClientSession } from 'mongoose';
import { AppError } from '../errors';
import { logger } from '../logger';
import { Attachment, type AttachmentDoc } from './attachment.model';
import { attachmentIsReferenced } from './media-refs';
import { storage } from './storage';

export async function claimAttachment(
  session: ClientSession | undefined,
  input: { attachmentId: string; uploadedBy: string; category: string; ownerType: string; ownerId: string }
): Promise<AttachmentDoc & { _id: unknown }> {
  const query = Attachment.findOneAndUpdate(
    {
      _id: input.attachmentId,
      uploadedBy: input.uploadedBy,
      category: input.category,
      $or: [{ ownerId: null }, { ownerType: input.ownerType, ownerId: input.ownerId }]
    },
    { $set: { ownerType: input.ownerType, ownerId: input.ownerId, claimedAt: new Date() } },
    { new: true, ...(session ? { session } : {}) }
  );
  const claimed = await query;
  if (!claimed) throw new AppError('VALIDATION', 'The file is missing, already owned, or does not belong to this upload');
  return claimed.toObject() as AttachmentDoc & { _id: unknown };
}

export async function releaseOwnedAttachment(attachmentId: string | null | undefined): Promise<void> {
  if (!attachmentId) return;
  if (await attachmentIsReferenced(attachmentId)) return;
  const row = await Attachment.findById(attachmentId);
  if (!row) return;
  try {
    await Attachment.deleteOne({ _id: row._id });
    await storage.delete(row.storageKey);
  } catch (err) {
    logger.warn({ err, attachmentId, storageKey: row.storageKey }, 'attachment release failed');
  }
}
