/** Shared intake attachment limits. Mobile and API must import these values. */

export const ATTACHMENT_LIMITS = {
  images: { maxCount: 6, maxBytes: 900_000 },
  videos: { maxCount: 2, maxBytes: 20 * 1024 * 1024, maxDurationSec: 60 },
  voice: { maxCount: 2, maxBytes: 5 * 1024 * 1024, maxDurationSec: 180 },
  documents: { maxCount: 2, maxBytes: 10 * 1024 * 1024 },
  combinedCount: 12,
  combinedBytes: 50 * 1024 * 1024,
  localDraftBytes: 50 * 1024 * 1024,
  deviceMediaBytes: 150 * 1024 * 1024,
  notesPlainMax: 8000,
  multipartMaxBytes: 20 * 1024 * 1024,
  unownedRetentionDays: 30
} as const;

export const INTAKE_ATTACHMENT_CATEGORY = 'service_intake';
export const COMPLETION_ATTACHMENT_CATEGORY = 'service';
export const PROFILE_ATTACHMENT_CATEGORY = 'profile';
export const LOGO_ATTACHMENT_CATEGORY = 'logo';
export const VEHICLE_PHOTO_CATEGORY = 'vehicle_photo';
export const ASSET_PHOTO_CATEGORY = 'asset_photo';
export const RECORD_DOCUMENT_CATEGORY = 'record_document';
export const EXPENSE_ATTACHMENT_CATEGORY = 'expense';
export const WORKFORCE_ATTACHMENT_CATEGORY = 'workforce';
export const SELFIE_ATTACHMENT_CATEGORY = 'selfie';

export const JSON_IMAGE_CATEGORIES = [
  'general',
  SELFIE_ATTACHMENT_CATEGORY,
  COMPLETION_ATTACHMENT_CATEGORY,
  PROFILE_ATTACHMENT_CATEGORY,
  LOGO_ATTACHMENT_CATEGORY,
  VEHICLE_PHOTO_CATEGORY,
  ASSET_PHOTO_CATEGORY,
  EXPENSE_ATTACHMENT_CATEGORY
] as const;

export const MULTIPART_ATTACHMENT_CATEGORIES = [
  INTAKE_ATTACHMENT_CATEGORY,
  RECORD_DOCUMENT_CATEGORY,
  EXPENSE_ATTACHMENT_CATEGORY,
  WORKFORCE_ATTACHMENT_CATEGORY
] as const;

export const MAX_COMPLETION_PHOTOS = 6;
export const MAX_EXPENSE_RECEIPTS = 6;
export const MAX_WORKFORCE_ATTACHMENTS = 2;

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document';

export function kindLimit(kind: AttachmentKind): { maxCount: number; maxBytes: number; maxDurationSec?: number } {
  if (kind === 'image') return ATTACHMENT_LIMITS.images;
  if (kind === 'video') return ATTACHMENT_LIMITS.videos;
  if (kind === 'audio') return ATTACHMENT_LIMITS.voice;
  return ATTACHMENT_LIMITS.documents;
}
