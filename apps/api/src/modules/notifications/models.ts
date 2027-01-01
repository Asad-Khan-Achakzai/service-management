import { Schema, type Types } from 'mongoose';
import type { NotificationPreferences } from '@vsp/shared';
import { globalModel, tenantModel } from '../../core/db/tenant-plugin';

export interface NotificationPreferenceDoc extends NotificationPreferences {
  _id: Types.ObjectId;
  companyId: Types.ObjectId;
  userId: string;
}

/** One row per user, created on the first change. A missing row means the defaults apply. */
const preferenceSchema = new Schema(
  {
    userId: { type: String, required: true },
    pushEnabled: { type: Boolean, default: true },
    categories: { type: Schema.Types.Mixed, default: {} },
    quietHours: {
      type: new Schema({ enabled: Boolean, startMinutes: Number, endMinutes: Number }, { _id: false }),
      default: null
    },
    timezone: { type: String, default: null }
  },
  { timestamps: true, collection: 'notification_preferences', minimize: false }
);
preferenceSchema.index({ companyId: 1, userId: 1 }, { unique: true });
export const NotificationPreference = tenantModel<NotificationPreferenceDoc>('NotificationPreference', preferenceSchema);

/** Prevents two operators from running the notification migration at the same time. */
export interface MigrationLockDoc {
  _id: string;
  owner: string;
  leaseUntil: Date;
}
export const MigrationLock = globalModel<MigrationLockDoc>(
  'MigrationLock',
  new Schema({ _id: String, owner: { type: String, required: true }, leaseUntil: { type: Date, required: true } }, { collection: 'migration_locks' })
);

export type AnnouncementStatus = 'draft' | 'publishing' | 'published' | 'withdrawn';

/** Company announcement. After publish, title, body, audience and priority cannot change. */
export interface AnnouncementDoc {
  _id: Types.ObjectId;
  companyId: Types.ObjectId;
  title: string;
  body: string;
  priority: 'normal' | 'high';
  audience: { kind: 'all' | 'roles'; roleIds: Types.ObjectId[] };
  status: AnnouncementStatus;
  contentHash: string;
  createdBy: string;
  publishedAt?: Date | null;
  publishedBy?: string | null;
  withdrawnAt?: Date | null;
  withdrawnBy?: string | null;
  /** Frozen at publish so later role changes cannot add or remove recipients. */
  audienceUserIds: string[];
  fanoutCursor: number;
  deliveredCount: number;
  createdAt?: Date;
  updatedAt?: Date;
}

const announcementSchema = new Schema<AnnouncementDoc>(
  {
    title: { type: String, required: true },
    body: { type: String, required: true },
    priority: { type: String, enum: ['normal', 'high'], required: true, default: 'normal' },
    audience: {
      type: new Schema(
        {
          kind: { type: String, enum: ['all', 'roles'], required: true },
          roleIds: { type: [Schema.Types.ObjectId], default: [] }
        },
        { _id: false }
      ),
      required: true
    },
    status: { type: String, enum: ['draft', 'publishing', 'published', 'withdrawn'], required: true, default: 'draft' },
    contentHash: { type: String, required: true },
    createdBy: { type: String, required: true },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: String, default: null },
    withdrawnAt: { type: Date, default: null },
    withdrawnBy: { type: String, default: null },
    audienceUserIds: { type: [String], default: [] },
    fanoutCursor: { type: Number, default: 0 },
    deliveredCount: { type: Number, default: 0 }
  },
  { timestamps: true, collection: 'announcements' }
);
announcementSchema.index({ companyId: 1, status: 1, createdAt: -1 });
export const Announcement = tenantModel<AnnouncementDoc>('Announcement', announcementSchema);
