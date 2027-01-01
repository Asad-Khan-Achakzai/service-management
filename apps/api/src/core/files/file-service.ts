import type { ClientSession } from 'mongoose';
import { requireTenantContext } from '../db/tenant-context';
import { logger } from '../logger';
import { Attachment, type AttachmentDoc } from './attachment.model';
import { checksumOf, newStorageKey, storage } from './storage';

export interface UploadInput {
  data: Buffer;
  mime: string;
  category?: string;
  sensitive?: boolean;
  uploadedBy: string;
}

/**
 * Persist an uploaded file and record an unattached attachment. It can later be attached
 * once, by its uploader, to a record they may write (plan section 22). Permission-checked
 * downloads via short-lived URLs are added with the file routes in P1.
 */
export async function saveUpload(input: UploadInput, session?: ClientSession): Promise<AttachmentDoc & { _id: unknown }> {
  const ctx = requireTenantContext();
  const category = input.category ?? 'general';
  const storageKey = newStorageKey(String(ctx.companyId), category);
  await storage.put(storageKey, input.data);

  try {
    const docs = await Attachment.create(
      [
        {
          companyId: ctx.companyId,
          storageKey,
          mime: input.mime,
          size: input.data.byteLength,
          checksum: checksumOf(input.data),
          uploadedBy: input.uploadedBy,
          ownerType: null,
          ownerId: null,
          category,
          sensitive: input.sensitive ?? false
        }
      ] as any,
      session ? { session } : undefined
    );
    return (docs[0] as any).toObject() as AttachmentDoc & { _id: unknown };
  } catch (err) {
    await storage.delete(storageKey).catch(deleteErr => {
      logger.warn({ err: deleteErr, storageKey }, 'failed to roll back uploaded object');
    });
    throw err;
  }
}
