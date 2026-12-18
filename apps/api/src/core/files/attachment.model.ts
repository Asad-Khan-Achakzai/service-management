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
    // Null until attached to an owning record, which can happen once, by the uploader.
    ownerType: { type: String, default: null },
    ownerId: { type: String, default: null },
    category: { type: String, required: true, default: 'general' },
    sensitive: { type: Boolean, required: true, default: false }
  },
  { timestamps: true, versionKey: false }
);

attachmentSchema.index({ companyId: 1, ownerType: 1, ownerId: 1 });

export const Attachment = tenantModel<AttachmentDoc>('Attachment', attachmentSchema);
