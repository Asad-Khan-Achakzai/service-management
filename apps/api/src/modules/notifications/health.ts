import { requireTenantContext } from '../../core/db/tenant-context';
import { Notification } from '../access/models';
import { OfferAlert } from '../offers/offer-alert.model';
import { PushDelivery } from './push.models';

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Counts only. No titles, bodies, tokens or user ids. */
export async function notificationHealth(): Promise<unknown> {
  const [created, read, openedFromPush, queued, attempted, ticketAccepted, receiptOk, failed, permanentlyFailed, skipped, expired, cancelled] = await Promise.all([
    Notification.countDocuments({}),
    Notification.countDocuments({ readAt: { $ne: null } }),
    Notification.countDocuments({ openedFromPushAt: { $ne: null } }),
    PushDelivery.countDocuments({ status: { $in: ['queued', 'held', 'retry_wait'] } }),
    PushDelivery.countDocuments({ attempts: { $gt: 0 } }),
    PushDelivery.countDocuments({ status: { $in: ['accepted', 'provider_confirmed'] } }),
    PushDelivery.countDocuments({ status: 'provider_confirmed' }),
    PushDelivery.countDocuments({ status: 'failed' }),
    PushDelivery.countDocuments({ status: 'failed', attempts: { $gte: 1 }, nextAttemptAt: null }),
    PushDelivery.countDocuments({ status: 'skipped' }),
    PushDelivery.countDocuments({ status: 'expired' }),
    PushDelivery.countDocuments({ status: 'cancelled' })
  ]);

  const alerts = await OfferAlert.find({ companyId: requireTenantContext().companyId }).select('devices closeReason offeredAt closedAt');
  let phonesAlerted = 0;
  let received = 0;
  let opened = 0;
  const responseMs: number[] = [];
  let expiredUnanswered = 0;
  for (const alert of alerts) {
    phonesAlerted += alert.devices.length;
    received += alert.devices.filter(device => device.receivedAt).length;
    opened += alert.devices.filter(device => device.openedAt).length;
    if (alert.closeReason === 'expired') expiredUnanswered += 1;
    if ((alert.closeReason === 'accepted' || alert.closeReason === 'rejected') && alert.closedAt && alert.offeredAt) {
      responseMs.push(alert.closedAt.getTime() - alert.offeredAt.getTime());
    }
  }

  return {
    inbox: { created, read, openedFromPush },
    push: { queued, attempted, ticketAccepted, receiptOk, failed, permanentlyFailed, skipped, expired, cancelled },
    offers: { phonesAlerted, received, opened, medianResponseMs: median(responseMs), expiredUnanswered }
  };
}
