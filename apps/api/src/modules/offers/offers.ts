import { createHmac, timingSafeEqual } from 'node:crypto';
import { AssignmentState } from '@vsp/shared';
import { z } from 'zod';
import { config } from '../../config/env';
import { requireTenantContext } from '../../core/db/tenant-context';
import { AppError } from '../../core/errors';
import { hub } from '../../core/realtime/hub';
import { zObjectId } from '../../core/validation/validate';
import type { Principal } from '../access/principal';
import { currentDevice } from '../notifications/devices';
import { PushDevice } from '../notifications/push.models';
import { ServiceAssignment } from '../ops/models';
import { driverForUser, getDriverOffer } from '../ops/services';
import { OfferAlert, type OfferAlertDoc } from './offer-alert.model';

/** Open offers for the signed-in driver, the one expiring first at the top. */
export async function currentOffers(userId: string): Promise<unknown> {
  const profile = await driverForUser(userId);
  const open = await ServiceAssignment.find({ driverId: profile._id, state: AssignmentState.Offered, expiresAt: { $gt: new Date() } }).sort({ expiresAt: 1 }).select('_id');
  return { serverTime: new Date(), offers: await Promise.all(open.map(row => getDriverOffer(userId, String(row._id)))) };
}

export function hintOfferProgress(alert: Pick<OfferAlertDoc, 'companyId' | 'serviceId' | 'assignmentId'>): void {
  hub.publish({
    id: `offer.changed:${String(alert.assignmentId)}:${Date.now()}`,
    companyId: String(alert.companyId),
    type: 'offer.changed',
    payload: { serviceId: String(alert.serviceId), assignmentId: String(alert.assignmentId) },
    audience: { permission: 'dispatch.assign' }
  });
}

/** The driver has the offer on screen. Evidence for the dispatcher, never an answer. */
export async function markOfferSeen(principal: Principal, assignmentId: string): Promise<unknown> {
  const profile = await driverForUser(principal.userId);
  const { companyId } = requireTenantContext();
  const alert = await OfferAlert.findOne({ companyId, assignmentId, driverId: profile._id });
  if (!alert) throw AppError.notFound();
  const device = await currentDevice(principal);
  if (!device) return { ok: true };
  const now = new Date();
  await PushDevice.updateOne({ _id: device._id }, { $set: { lastSeenAt: now, lastReceiptAt: now } });
  const known = await OfferAlert.updateOne({ _id: alert._id, 'devices.pushDeviceId': device._id }, { $set: { 'devices.$.openedAt': now } });
  if (!known.matchedCount) {
    // Opened from inside the app before any push was sent to this phone.
    await OfferAlert.updateOne(
      { _id: alert._id, 'devices.pushDeviceId': { $ne: device._id } },
      { $push: { devices: { pushDeviceId: device._id, platform: device.platform, deviceName: device.deviceName, openedAt: now } } }
    );
  }
  hintOfferProgress(alert);
  return { ok: true };
}

/** Lets one phone report one alert. It grants nothing else and is worthless after the offer. */
export function receiptSecret(seed: string, pushDeviceId: unknown): string {
  return createHmac('sha256', seed).update(`offer-receipt:${String(pushDeviceId)}`).digest('base64url');
}

export const receiptBody = z.object({ assignmentId: zObjectId, deviceId: zObjectId, secret: z.string().min(20).max(100), shown: z.boolean() }).strict();

export async function recordOfferReceipt(input: z.infer<typeof receiptBody>): Promise<void> {
  const alert = await OfferAlert.findOne({ assignmentId: input.assignmentId, 'devices.pushDeviceId': input.deviceId }).select('+seed');
  const given = Buffer.from(input.secret);
  const expected = Buffer.from(receiptSecret(alert?.seed ?? 'unknown-alert', input.deviceId));
  if (!alert || given.length !== expected.length || !timingSafeEqual(given, expected)) throw AppError.notFound();
  const now = new Date();
  await OfferAlert.updateOne({ _id: alert._id, 'devices.pushDeviceId': input.deviceId }, { $set: { 'devices.$.receivedAt': now, 'devices.$.shown': input.shown } });
  await PushDevice.updateOne({ _id: input.deviceId, status: 'active' }, { $set: { lastReceiptAt: now } });
  hintOfferProgress(alert);
}

/** Delivery progress of the latest offer for a service, for the dispatcher. */
export async function offerProgress(serviceId: string): Promise<unknown> {
  const { companyId } = requireTenantContext();
  const alert = await OfferAlert.findOne({ companyId, serviceId }).sort({ offeredAt: -1, _id: -1 });
  if (!alert) return null;
  const assignment = await ServiceAssignment.findById(alert.assignmentId);
  if (!assignment) return null;
  return {
    assignmentId: String(alert.assignmentId),
    driverId: String(alert.driverId),
    state: assignment.state,
    closeReason: assignment.closeReason ?? null,
    rejectReason: assignment.rejectReason ?? null,
    offeredAt: alert.offeredAt,
    expiresAt: alert.expiresAt,
    respondedAt: assignment.respondedAt ?? null,
    serverTime: new Date(),
    alertsEnabled: config.offerAlertsEnabled,
    alertsSent: alert.roundsSent,
    unreachable: Boolean(alert.unreachableSentAt),
    devices: alert.devices.map(device => ({
      platform: device.platform,
      name: device.deviceName,
      attempts: device.attempts,
      acceptedByExpoAt: device.ticketAcceptedAt,
      acceptedByProviderAt: device.providerConfirmedAt,
      receivedByPhoneAt: device.receivedAt,
      shownByPhone: device.shown,
      openedAt: device.openedAt,
      errorCode: device.errorCode
    }))
  };
}
