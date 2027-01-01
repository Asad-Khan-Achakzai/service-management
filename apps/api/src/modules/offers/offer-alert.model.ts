import { Schema, type Types } from 'mongoose';
import { globalModel } from '../../core/db/tenant-plugin';

export type OfferCloseReason = 'accepted' | 'rejected' | 'expired' | 'cancelled' | 'reassigned' | 'driver_unavailable';

/** What is known about one phone for one offer. Each field is separate evidence. */
export interface OfferAlertDevice {
  pushDeviceId: Types.ObjectId;
  platform: 'ios' | 'android';
  deviceName: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  /** Expo accepted the latest message. */
  ticketId: string | null;
  ticketAcceptedAt: Date | null;
  /** Apple or Google accepted it. */
  providerConfirmedAt: Date | null;
  /** The phone itself reported it (Android service). */
  receivedAt: Date | null;
  /** The phone reported that it could show the alert. False means the channel is blocked. */
  shown: boolean | null;
  /** The driver opened the offer screen. */
  openedAt: Date | null;
  stopSentAt: Date | null;
  errorCode: string | null;
}

/**
 * Alert progress for one driver offer. The assignment stays the source of truth for whether
 * the offer is open; this row only records which alerts were sent and which must be stopped.
 *
 * Infrastructure collection like `jobs` and `outbox_events`: one dispatcher serves every
 * company, so `companyId` is stored and matched explicitly instead of through the tenant plugin.
 */
export interface OfferAlertDoc {
  companyId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  serviceId: Types.ObjectId;
  driverId: Types.ObjectId;
  /** Null when the driver has no login, so no phone can ever ring. */
  userId: string | null;
  /** active: rounds are sent. closing: stop messages are owed. closed: nothing left to do. */
  state: 'active' | 'closing' | 'closed';
  closeReason: OfferCloseReason | null;
  closedAt: Date | null;
  /** Phone that answered. It already stopped itself, so it gets no stop message. */
  answeredDeviceId: string | null;
  /** Increases with every message, so a phone can ignore one that arrives late. */
  seq: number;
  /** Random per alert. Receipt secrets are derived from it and it is never returned. */
  seed: string;
  devices: OfferAlertDevice[];
  offeredAt: Date;
  expiresAt: Date;
  roundsSent: number;
  nextActionAt: Date | null;
  noResponseSentAt: Date | null;
  unreachableSentAt: Date | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  lastError: string | null;
  deleteAt: Date | null;
}

const schema = new Schema(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    assignmentId: { type: Schema.Types.ObjectId, required: true },
    serviceId: { type: Schema.Types.ObjectId, required: true },
    driverId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: String, default: null },
    state: { type: String, enum: ['active', 'closing', 'closed'], required: true, default: 'active' },
    closeReason: { type: String, default: null },
    closedAt: { type: Date, default: null },
    answeredDeviceId: { type: String, default: null },
    seq: { type: Number, required: true, default: 0 },
    seed: { type: String, required: true, select: false },
    devices: {
      type: [
        new Schema(
          {
            pushDeviceId: { type: Schema.Types.ObjectId, required: true },
            platform: { type: String, required: true },
            deviceName: { type: String, default: null },
            attempts: { type: Number, default: 0 },
            lastAttemptAt: { type: Date, default: null },
            ticketId: { type: String, default: null },
            ticketAcceptedAt: { type: Date, default: null },
            providerConfirmedAt: { type: Date, default: null },
            receivedAt: { type: Date, default: null },
            shown: { type: Boolean, default: null },
            openedAt: { type: Date, default: null },
            stopSentAt: { type: Date, default: null },
            errorCode: { type: String, default: null }
          },
          { _id: false }
        )
      ],
      default: []
    },
    offeredAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    roundsSent: { type: Number, required: true, default: 0 },
    nextActionAt: { type: Date, default: null },
    noResponseSentAt: { type: Date, default: null },
    unreachableSentAt: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    deleteAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'offer_alerts' }
);
schema.index({ assignmentId: 1 }, { unique: true });
schema.index({ nextActionAt: 1 }, { partialFilterExpression: { nextActionAt: { $type: 'date' } } });
schema.index({ companyId: 1, serviceId: 1, offeredAt: -1 });
schema.index({ deleteAt: 1 }, { expireAfterSeconds: 0 });

export const OfferAlert = globalModel<OfferAlertDoc>('OfferAlert', schema);
