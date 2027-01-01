import { Schema, type Types } from 'mongoose';
import { OutboxStatus } from '@vsp/shared';
import { globalModel } from '../db/tenant-plugin';

export interface OutboxDoc {
  companyId: Types.ObjectId;
  type: string;
  entity?: { type: string; id: string };
  payload?: unknown;
  audience?: { permission?: string; userIds?: string[] };
  status: OutboxStatus;
  lockedBy: string | null;
  lockedUntil: Date | null;
  attempts: number;
  dispatchedAt: Date | null;
  nextAttemptAt: Date | null;
  lastError: string | null;
  /** Set only after dispatch, so an undelivered or dead event is never removed by TTL. */
  deleteAt: Date | null;
  createdAt: Date;
}

const outboxSchema = new Schema<OutboxDoc>(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    entity: {
      type: { type: String },
      id: { type: String }
    },
    payload: { type: Schema.Types.Mixed },
    audience: {
      permission: { type: String },
      userIds: { type: [String] }
    },
    status: { type: String, required: true, default: OutboxStatus.Pending },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    attempts: { type: Number, required: true, default: 0 },
    dispatchedAt: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: null },
    lastError: { type: String, default: null },
    deleteAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() }
  },
  { versionKey: false }
);

outboxSchema.index({ status: 1, _id: 1 });
outboxSchema.index({ status: 1, nextAttemptAt: 1, _id: 1 });
outboxSchema.index({ deleteAt: 1 }, { expireAfterSeconds: 0 });

export const OutboxEvent = globalModel<OutboxDoc>('OutboxEvent', outboxSchema);
