import { Schema, type Types } from 'mongoose';
import { globalModel } from '../db/tenant-plugin';

export interface AuditDoc {
  companyId: Types.ObjectId | null;
  actor: { type: string; id?: string; label: string };
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  requestId?: string;
  ip?: string;
  at: Date;
}

const auditSchema = new Schema<AuditDoc>(
  {
    companyId: { type: Schema.Types.ObjectId, default: null },
    actor: {
      type: { type: String, required: true },
      id: { type: String },
      label: { type: String, required: true }
    },
    action: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: String },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    requestId: { type: String },
    ip: { type: String },
    at: { type: Date, required: true, default: () => new Date() }
  },
  { versionKey: false }
);

auditSchema.index({ companyId: 1, at: -1 });
auditSchema.index({ companyId: 1, entityType: 1, entityId: 1 });

// Insert-only: no update/delete path is exposed by any service, and in production the
// application database role is granted insert + find only on this collection.
export const AuditLog = globalModel<AuditDoc>('AuditLog', auditSchema);
