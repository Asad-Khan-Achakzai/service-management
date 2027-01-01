import { Schema, type Types } from 'mongoose';
import { tenantModel } from '../db/tenant-plugin';

export interface AttachmentDoc {
  companyId: Types.ObjectId;
  storageKey: string;
  mime: string;
  size: number;
  checksum: string;
  uploadedBy: string;
  ownerType: string | null;
  ownerId: string | null;
  category: string;
  sensitive: boolean;
  clientUploadId?: string | null;
  originalName?: string | null;
  kind?: string | null;
  durationMs?: number | null;
  claimedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const attachmentSchema = new Schema<AttachmentDoc>(
  {
    storageKey: { type: String, required: true },
    mime: { type: String, required: true },
    size: { type: Number, required: true },
    checksum: { type: String, required: true },
    uploadedBy: { type: String, required: true },
    ownerType: { type: String, default: null },
    ownerId: { type: String, default: null },
    category: { type: String, required: true, default: 'general' },
    sensitive: { type: Boolean, required: true, default: false },
    clientUploadId: { type: String, default: null },
    originalName: { type: String, default: null },
    kind: { type: String, default: null },
    durationMs: { type: Number, default: null },
    claimedAt: { type: Date, default: null }
  },
  { timestamps: true, versionKey: false }
);

attachmentSchema.index({ companyId: 1, ownerType: 1, ownerId: 1 });
attachmentSchema.index(
  { companyId: 1, uploadedBy: 1, clientUploadId: 1 },
  { unique: true, partialFilterExpression: { clientUploadId: { $type: 'string' } } }
);
attachmentSchema.index({ companyId: 1, ownerId: 1, category: 1, createdAt: 1 });

export const Attachment = tenantModel<AttachmentDoc>('Attachment', attachmentSchema);
