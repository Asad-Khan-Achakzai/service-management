import { Schema, type Types } from 'mongoose';
import type { PushCapabilities } from '@vsp/shared';
import { globalModel } from '../../core/db/tenant-plugin';

/**
 * Both collections serve one background dispatcher for every company, like `jobs`, so they
 * are global models. Every request path filters by `companyId` and `userId` explicitly.
 */

export type PushDeviceStatus = 'pending' | 'active' | 'revoked' | 'invalid';

/** One phone login. Ownership comes from the refresh-token family, never from the request. */
export interface PushDeviceDoc {
  companyId: Types.ObjectId;
  userId: string;
  tokenFamilyId: string;
  /** Client-chosen label from the login record. Never proof of ownership. */
  deviceId: string;
  platform: 'ios' | 'android';
  deviceName: string | null;
  appVersion: string | null;
  status: PushDeviceStatus;
  /** Token that has proved it reaches this login. Never returned or logged. */
  expoPushToken: string | null;
  /** New or rotated token waiting for its challenge. The verified token keeps working meanwhile. */
  pendingToken: string | null;
  challengeHash: string | null;
  challengeSentAt: Date | null;
  challengeExpiresAt: Date | null;
  /** When this login started. An older login can never take a token from a newer one. */
  sessionIssuedAt: Date;
  capabilities: PushCapabilities;
  testHash: string | null;
  testExpiresAt: Date | null;
  testConfirmedAt: Date | null;
  verifiedAt: Date | null;
  lastSeenAt: Date;
  /** Last time this phone itself reported receiving or opening something. */
  lastReceiptAt: Date | null;
  revokedAt: Date | null;
  revokeReason: string | null;
  deleteAt: Date | null;
}

const deviceSchema = new Schema(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: String, required: true },
    tokenFamilyId: { type: String, required: true },
    deviceId: { type: String, required: true },
    platform: { type: String, enum: ['ios', 'android'], required: true },
    deviceName: { type: String, default: null },
    appVersion: { type: String, default: null },
    status: { type: String, enum: ['pending', 'active', 'revoked', 'invalid'], required: true, default: 'pending' },
    expoPushToken: { type: String, default: null },
    pendingToken: { type: String, default: null },
    challengeHash: { type: String, default: null },
    challengeSentAt: { type: Date, default: null },
    challengeExpiresAt: { type: Date, default: null },
    sessionIssuedAt: { type: Date, required: true },
    capabilities: { type: Schema.Types.Mixed, default: () => ({ notifications: 'undetermined' }) },
    testHash: { type: String, default: null },
    testExpiresAt: { type: Date, default: null },
    testConfirmedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
    lastSeenAt: { type: Date, required: true },
    lastReceiptAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    revokeReason: { type: String, default: null },
    deleteAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'push_devices' }
);
deviceSchema.index({ tokenFamilyId: 1 }, { unique: true });
deviceSchema.index({ expoPushToken: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
deviceSchema.index({ companyId: 1, userId: 1, status: 1 });
deviceSchema.index({ deleteAt: 1 }, { expireAfterSeconds: 0 });
export const PushDevice = globalModel<PushDeviceDoc>('PushDevice', deviceSchema);

export const DELIVERY_STATUSES = [
  'queued',
  'held',
  'sending',
  'retry_wait',
  'accepted',
  'provider_confirmed',
  'outcome_unknown',
  'failed',
  'skipped',
  'expired',
  'cancelled'
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Not yet handed to Expo, so still possible to stop. */
export const WAITING: DeliveryStatus[] = ['queued', 'held', 'retry_wait'];

/**
 * One ordinary push to one phone. `accepted` means Expo took it and `provider_confirmed`
 * means Apple or Google took it. Neither proves the phone displayed it.
 */
export interface PushDeliveryDoc {
  companyId: Types.ObjectId;
  notificationId: Types.ObjectId;
  pushDeviceId: Types.ObjectId;
  userId: string;
  type: string;
  subjectKey: string | null;
  status: DeliveryStatus;
  reason: string | null;
  attempts: number;
  nextAttemptAt: Date | null;
  lockToken: string | null;
  lockedUntil: Date | null;
  /** A send was interrupted before its result was saved, so the message may arrive twice. */
  possibleDuplicate: boolean;
  ticketId: string | null;
  ticketAcceptedAt: Date | null;
  receiptAt: Date | null;
  errorCode: string | null;
  requeuedAt: Date | null;
  sendDeadlineAt: Date;
  /** Set only in a final state, so TTL can never remove work in progress. */
  deleteAt: Date | null;
  createdAt?: Date;
}

const deliverySchema = new Schema(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    notificationId: { type: Schema.Types.ObjectId, required: true },
    pushDeviceId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: String, required: true },
    type: { type: String, required: true },
    subjectKey: { type: String, default: null },
    status: { type: String, enum: DELIVERY_STATUSES, required: true },
    reason: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    lockToken: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    possibleDuplicate: { type: Boolean, default: false },
    ticketId: { type: String, default: null },
    ticketAcceptedAt: { type: Date, default: null },
    receiptAt: { type: Date, default: null },
    errorCode: { type: String, default: null },
    requeuedAt: { type: Date, default: null },
    sendDeadlineAt: { type: Date, required: true },
    deleteAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'push_deliveries' }
);
deliverySchema.index({ notificationId: 1, pushDeviceId: 1 }, { unique: true });
deliverySchema.index({ status: 1, nextAttemptAt: 1 });
deliverySchema.index({ companyId: 1, createdAt: -1 });
deliverySchema.index({ companyId: 1, subjectKey: 1, status: 1 });
deliverySchema.index({ pushDeviceId: 1, status: 1 });
deliverySchema.index({ deleteAt: 1 }, { expireAfterSeconds: 0 });
export const PushDelivery = globalModel<PushDeliveryDoc>('PushDelivery', deliverySchema);
