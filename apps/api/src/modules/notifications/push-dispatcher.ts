import { randomUUID } from 'node:crypto';
import { mergePreferences, pushDecision } from '@vsp/shared';
import { config } from '../../config/env';
import { runAsSystem } from '../../core/db/tenant-context';
import { logger } from '../../core/logger';
import { Company, Notification } from '../access/models';
import { DELIVERY_RETENTION_MS } from './consumer';
import { invalidateDevice, sendableDevices } from './devices';
import { NotificationPreference } from './models';
import { PushDelivery, type PushDeliveryDoc } from './push.models';
import { ordinaryMessage } from './push-payload';
import { RECEIPT_BATCH, SEND_BATCH, pushTransport, type PushMessage } from './push-provider';
import { stillPermitted } from './recipients';
import { isStillRelevant } from './relevance';
import { whenNotificationsReady } from './runtime';

const LEASE_MS = 60_000;
const POLL_MS = 2_000;
const RECEIPT_DELAY_MS = 15 * 60_000;
const RECEIPT_GIVE_UP_MS = 24 * 60 * 60_000;
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000];

type Delivery = PushDeliveryDoc & { _id: unknown };

/** Claim one due delivery, including one whose worker died while sending. */
async function claim(now: Date): Promise<Delivery | null> {
  const lockToken = randomUUID();
  const lease = { lockToken, lockedUntil: new Date(now.getTime() + LEASE_MS) };
  const due = await PushDelivery.findOneAndUpdate(
    { status: { $in: ['queued', 'held', 'retry_wait'] }, nextAttemptAt: { $lte: now } },
    { $set: { status: 'sending', nextAttemptAt: lease.lockedUntil, ...lease }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, new: true }
  );
  if (due) return due as Delivery;
  return (await PushDelivery.findOneAndUpdate(
    { status: 'sending', nextAttemptAt: { $lte: now }, lockedUntil: { $lte: now } },
    { $set: { nextAttemptAt: lease.lockedUntil, possibleDuplicate: true, ...lease }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, new: true }
  )) as Delivery | null;
}

/** Move a claimed delivery on. A worker that lost its lease changes nothing. */
async function settle(row: Delivery, change: Partial<PushDeliveryDoc>, final: boolean): Promise<void> {
  await PushDelivery.updateOne(
    { _id: row._id, status: 'sending', lockToken: row.lockToken },
    { $set: { lockToken: null, lockedUntil: null, ...(final ? { nextAttemptAt: null, deleteAt: new Date(Date.now() + DELIVERY_RETENTION_MS) } : {}), ...change } }
  );
}

function retryAt(attempts: number, now: Date, retryAfterMs?: number): Date {
  const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0]!;
  return new Date(now.getTime() + Math.max(wait, retryAfterMs ?? 0));
}

/** Decide again, just before sending, whether this push should still go out. */
async function prepare(row: Delivery, now: Date): Promise<PushMessage | null> {
  if (row.sendDeadlineAt <= now) {
    await settle(row, { status: 'expired', reason: 'deadline' }, true);
    return null;
  }
  return runAsSystem(row.companyId, 'push.dispatch', async () => {
    const skip = async (reason: string, status: 'skipped' | 'cancelled' = 'skipped') => {
      await settle(row, { status, reason }, true);
      return null;
    };
    const notification = await Notification.findById(row.notificationId);
    if (!notification) return skip('removed');
    if (notification.readAt) return skip('already_read');
    const [device] = (await sendableDevices(row.companyId, [row.userId])).filter(item => String(item._id) === String(row.pushDeviceId));
    if (!device) return skip('no_active_login');
    if (!(await stillPermitted(null, [row.userId], notification.requires)).length) return skip('permission_removed');
    if (!(await isStillRelevant(notification))) return skip('superseded', 'cancelled');
    const [stored, company] = await Promise.all([NotificationPreference.findOne({ userId: row.userId }).lean(), Company.findById(row.companyId).select('timezone')]);
    const decision = pushDecision(row.type, mergePreferences(stored), now, company?.timezone ?? 'UTC');
    if (decision.action === 'skip') return skip(decision.reason);
    if (decision.action === 'hold') {
      await settle(row, { status: 'held', nextAttemptAt: decision.until, attempts: row.attempts - 1 }, false);
      return null;
    }
    const unread = await Notification.countDocuments({ userId: row.userId, inApp: { $ne: false }, readAt: null });
    return ordinaryMessage(
      {
        token: device.expoPushToken!,
        notificationId: String(notification._id),
        type: notification.type,
        title: notification.title,
        body: notification.body,
        destination: notification.destination ? { kind: notification.destination.kind as never, id: notification.destination.id } : null,
        unread,
        deadline: row.sendDeadlineAt
      },
      now
    );
  });
}

/** Send up to one Expo batch. Returns how many deliveries were handled. */
export async function dispatchPushes(): Promise<number> {
  const now = new Date();
  const batch: Array<{ row: Delivery; message: PushMessage }> = [];
  let handled = 0;
  while (batch.length < SEND_BATCH && handled < SEND_BATCH * 2) {
    const row = await claim(now);
    if (!row) break;
    handled += 1;
    try {
      const message = await prepare(row, now);
      if (message) batch.push({ row, message });
    } catch (err) {
      logger.error({ err, deliveryId: String(row._id) }, 'push preparation failed');
      await settle(row, { status: 'retry_wait', nextAttemptAt: retryAt(row.attempts, now), errorCode: 'PreparationFailed' }, false);
    }
  }
  if (!batch.length) return handled;
  const results = await pushTransport().send(batch.map(item => item.message));
  const after = new Date();
  for (const [index, { row }] of batch.entries()) {
    const result = results[index]!;
    if (result.kind === 'accepted') {
      await settle(row, { status: 'accepted', ticketId: result.ticketId, ticketAcceptedAt: after, errorCode: null, nextAttemptAt: new Date(after.getTime() + RECEIPT_DELAY_MS) }, false);
    } else if (result.kind === 'invalid_device') {
      await settle(row, { status: 'failed', errorCode: result.code, reason: 'invalid_device' }, true);
      await invalidateDevice(row.pushDeviceId, result.code);
    } else if (result.kind === 'permanent') {
      await settle(row, { status: 'failed', errorCode: result.code, reason: 'permanent' }, true);
    } else {
      const next = retryAt(row.attempts, after, result.retryAfterMs);
      const possibleDuplicate = row.possibleDuplicate || result.uncertain === true;
      if (next >= row.sendDeadlineAt) await settle(row, { status: 'expired', reason: 'deadline', errorCode: result.code, possibleDuplicate }, true);
      else await settle(row, { status: 'retry_wait', nextAttemptAt: next, errorCode: result.code, possibleDuplicate }, false);
    }
  }
  return handled;
}

/** Ask Expo what Apple or Google said about accepted messages. */
export async function checkReceipts(): Promise<number> {
  const now = new Date();
  const rows = (await PushDelivery.find({ status: 'accepted', nextAttemptAt: { $lte: now } }).sort({ nextAttemptAt: 1 }).limit(RECEIPT_BATCH)) as unknown as Delivery[];
  if (!rows.length) return 0;
  const receipts = await pushTransport().receipts(rows.map(row => row.ticketId!));
  for (const row of rows) {
    // Conditions on status and ticket make a second worker's identical update harmless.
    const own = { _id: row._id, status: 'accepted', ticketId: row.ticketId };
    const receipt = receipts.get(row.ticketId!);
    const final = { nextAttemptAt: null, deleteAt: new Date(now.getTime() + DELIVERY_RETENTION_MS) };
    if (!receipt) {
      const tooOld = now.getTime() - row.ticketAcceptedAt!.getTime() > RECEIPT_GIVE_UP_MS;
      await PushDelivery.updateOne(own, { $set: tooOld ? { status: 'outcome_unknown', ...final } : { nextAttemptAt: new Date(now.getTime() + RECEIPT_DELAY_MS) } });
    } else if (receipt.kind === 'ok') {
      await PushDelivery.updateOne(own, { $set: { status: 'provider_confirmed', receiptAt: now, ...final } });
    } else if (receipt.kind === 'retry' && retryAt(row.attempts, now) < row.sendDeadlineAt) {
      await PushDelivery.updateOne(own, { $set: { status: 'retry_wait', receiptAt: now, errorCode: receipt.code, ticketId: null, nextAttemptAt: retryAt(row.attempts, now) } });
    } else {
      await PushDelivery.updateOne(own, { $set: { status: 'failed', receiptAt: now, errorCode: receipt.code, reason: receipt.kind, ...final } });
      if (receipt.kind === 'invalid_device') await invalidateDevice(row.pushDeviceId, receipt.code);
    }
  }
  return rows.length;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startPushDispatcher(): void {
  if (timer || !config.pushEnabled) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    (async () => {
      for (let guard = 0; guard < 10 && (await dispatchPushes()) > 0; guard += 1);
      await checkReceipts();
    })()
      .catch(err => logger.error({ err }, 'push dispatcher failed'))
      .finally(() => (running = false));
  }, POLL_MS);
  logger.info('push dispatcher started');
}

export function stopPushDispatcher(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

whenNotificationsReady(startPushDispatcher, stopPushDispatcher);
