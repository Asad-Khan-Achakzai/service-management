import { Schema, type Types } from 'mongoose';
import { globalModel } from '../db/tenant-plugin';

export interface IdempotencyDoc {
  companyId: Types.ObjectId | null;
  userId: string;
  key: string;
  requestHash: string;
  statusCode: number;
  response: unknown;
  createdAt: Date;
  expiresAt: Date;
}

const idempotencySchema = new Schema<IdempotencyDoc>(
  {
    companyId: { type: Schema.Types.ObjectId, default: null },
    userId: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    statusCode: { type: Number, required: true },
    response: { type: Schema.Types.Mixed },
    createdAt: { type: Date, required: true, default: () => new Date() },
    expiresAt: { type: Date, required: true }
  },
  { versionKey: false }
);

idempotencySchema.index({ companyId: 1, userId: 1, key: 1 }, { unique: true });
idempotencySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IdempotencyKey = globalModel<IdempotencyDoc>('IdempotencyKey', idempotencySchema);
