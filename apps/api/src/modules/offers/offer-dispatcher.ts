import { randomUUID } from 'node:crypto';
import type { HydratedDocument, Types } from 'mongoose';
import { AssignmentState, offerAlertSchedule } from '@vsp/shared';
import { config } from '../../config/env';
import { runAsSystem } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { logger } from '../../core/logger';
import { invalidateDevice, sendableDevices, type PushDeviceRow } from '../notifications/devices';
import { publishNotification } from '../notifications/publish';
import { PushDevice } from '../notifications/push.models';
import { offerMessage, offerStopMessage } from '../notifications/push-payload';
import { pushTransport } from '../notifications/push-provider';
import { assignerOrDispatchers } from '../notifications/recipients';
import { whenNotificationsReady } from '../notifications/runtime';
import { ServiceAssignment, ServiceJob, type AssignmentDoc } from '../ops/models';
import { expireOffer } from '../ops/services';
import { OfferAlert, type OfferAlertDoc } from './offer-alert.model';
import { offerSubject } from './offer-alerts';
import { hintOfferProgress, receiptSecret } from './offers';

const LEASE_MS = 45_000;
const POLL_MS = 1_000;
const RETRY_MS = 5_000;
const STOP_WINDOW_MS = 2 * 60_000;
/** A phone showing the offer screen already rings by itself. */
const OPEN_PAUSE_MS = 30_000;
const RECEIPT_AFTER_MS = 20_000;

type Alert = HydratedDocument<OfferAlertDoc>;
type Assignment = AssignmentDoc & { _id: Types.ObjectId };

async function claim(): Promise<Alert | null> {
  const now = new Date();
  return OfferAlert.findOneAndUpdate(
    { nextActionAt: { $lte: now }, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedBy: randomUUID(), lockedUntil: new Date(now.getTime() + LEASE_MS) } },
    { sort: { nextActionAt: 1 }, new: true }
  ).select('+seed');
}

/** Free the lease and schedule the next look, unless the offer closed meanwhile and set its own time. */
async function release(alert: Alert, state: OfferAlertDoc['state'], nextActionAt: Date | null, change: Record<string, unknown> = {}): Promise<void> {
  const kept = await OfferAlert.updateOne({ _id: alert._id, lockedBy: alert.lockedBy, state }, { $set: { ...change, nextActionAt, lockedBy: null, lockedUntil: null } });
  if (!kept.matchedCount) await OfferAlert.updateOne({ _id: alert._id, lockedBy: alert.lockedBy }, { $set: { lockedBy: null, lockedUntil: null } });
}

async function tellAssigner(alert: Alert, assignment: Assignment, kind: 'unreachable' | 'no_response'): Promise<void> {
  const field = kind === 'unreachable' ? 'unreachableSentAt' : 'noResponseSentAt';
  await withTransaction(async session => {
    const first = await OfferAlert.updateOne({ _id: alert._id, state: 'active', [field]: null }, { $set: { [field]: new Date() } }, { session });
    if (!first.modifiedCount) return;
    const service = await ServiceJob.findById(alert.serviceId).select('reference').session(session);
    if (!service) return;
    await publishNotification(session, {
      type: kind === 'unreachable' ? 'dispatch.unreachable' : 'dispatch.no_response',
      dedupKey: `offer:${String(alert.assignmentId)}:${kind}`,
      userIds: await assignerOrDispatchers(session, assignment.assignedBy),
      title: kind === 'unreachable' ? 'Driver could not be alerted' : 'Driver has not responded',
      body: kind === 'unreachable' ? `No phone could be alerted about ${service.reference}. Call the driver or choose another.` : `${service.reference} has not been answered yet. You can wait or choose another driver.`,
      destination: { kind: 'dispatch', id: String(alert.serviceId) },
      subjectKey: offerSubject(alert.assignmentId)
    });
  });
}

/** Record that phones will be tried, before anything leaves, so a crash cannot hide an attempt. */
async function noteAttempts(alert: Alert, devices: PushDeviceRow[], now: Date): Promise<void> {
  for (const device of devices) {
    const known = await OfferAlert.updateOne(
      { _id: alert._id, 'devices.pushDeviceId': device._id },
      { $set: { 'devices.$.lastAttemptAt': now }, $inc: { 'devices.$.attempts': 1 } }
    );
    if (!known.matchedCount) {
      await OfferAlert.updateOne(
        { _id: alert._id, 'devices.pushDeviceId': { $ne: device._id } },
        { $push: { devices: { pushDeviceId: device._id, platform: device.platform, deviceName: device.deviceName, attempts: 1, lastAttemptAt: now } } }
      );
    }
  }
}

/** Send one round. Returns whether any phone was accepted, and whether a retry is worthwhile. */
async function ring(alert: Alert, devices: PushDeviceRow[]): Promise<{ accepted: boolean; retry: boolean }> {
  const service = await runInCompany(alert, async () => ServiceJob.findById(alert.serviceId).select('reference typeSnapshot'));
  if (!service) return { accepted: false, retry: false };
  const now = new Date();
  await noteAttempts(alert, devices, now);
  // The increment and the state check are one operation: a closed offer can never ring again.
  const round = await OfferAlert.findOneAndUpdate({ _id: alert._id, state: 'active', lockedBy: alert.lockedBy, expiresAt: { $gt: now } }, { $inc: { seq: 1, roundsSent: 1 } }, { new: true });
  if (!round) return { accepted: false, retry: false };
  const category = (service.typeSnapshot as { name?: string } | null)?.name ?? 'Service';
  const results = await pushTransport().send(
    devices.map(device =>
      offerMessage(
        {
          token: device.expoPushToken!,
          platform: device.platform,
          assignmentId: String(alert.assignmentId),
          seq: round.seq,
          reference: service.reference,
          category,
          expiresAt: alert.expiresAt,
          receipt: device.platform === 'android' ? { deviceId: String(device._id), secret: receiptSecret(alert.seed, device._id) } : undefined
        },
        now
      )
    )
  );
  let accepted = false;
  let retry = false;
  for (const [index, device] of devices.entries()) {
    const result = results[index]!;
    if (result.kind === 'accepted') accepted = true;
    if (result.kind === 'retry') retry = true;
    await OfferAlert.updateOne(
      { _id: alert._id, 'devices.pushDeviceId': device._id },
      {
        $set:
          result.kind === 'accepted'
            ? { 'devices.$.ticketId': result.ticketId, 'devices.$.ticketAcceptedAt': new Date(), 'devices.$.errorCode': null }
            : { 'devices.$.errorCode': result.code }
      }
    );
    if (result.kind === 'invalid_device') await invalidateDevice(device._id, result.code);
  }
  return { accepted, retry };
}

const runInCompany = <T>(alert: Alert, fn: () => Promise<T>): Promise<T> => runAsSystem(alert.companyId, 'offer.dispatch', fn);

async function checkProvider(alert: Alert, now: Date): Promise<void> {
  const waiting = alert.devices.filter(device => device.ticketId && device.ticketAcceptedAt && now.getTime() - device.ticketAcceptedAt.getTime() >= RECEIPT_AFTER_MS);
  if (!waiting.length) return;
  const receipts = await pushTransport().receipts(waiting.map(device => device.ticketId!));
  for (const device of waiting) {
    const receipt = receipts.get(device.ticketId!);
    if (!receipt) continue;
    await OfferAlert.updateOne(
      { _id: alert._id, devices: { $elemMatch: { pushDeviceId: device.pushDeviceId, ticketId: device.ticketId } } },
      { $set: receipt.kind === 'ok' ? { 'devices.$.providerConfirmedAt': now, 'devices.$.errorCode': null } : { 'devices.$.errorCode': receipt.code } }
    );
    if (receipt.kind === 'invalid_device') await invalidateDevice(device.pushDeviceId, receipt.code);
  }
}

async function advance(alert: Alert): Promise<void> {
  const now = new Date();
  const assignment = (await ServiceAssignment.findById(alert.assignmentId)) as unknown as Assignment | null;
  if (!assignment || assignment.state !== AssignmentState.Offered) {
    await release(alert, 'active', now, { state: 'closing', closeReason: alert.closeReason ?? 'cancelled', closedAt: now });
    return;
  }
  if (alert.expiresAt <= now) {
    await expireOffer(String(alert.assignmentId));
    await release(alert, 'active', new Date(now.getTime() + RETRY_MS));
    return;
  }
  const offered = alert.offeredAt.getTime();
  const duration = (alert.expiresAt.getTime() - offered) / 1000;
  const half = new Date(offered + (duration / 2) * 1000);
  const upcoming = offerAlertSchedule(duration).map(step => new Date(offered + step * 1000)).filter(at => at > now);
  let retrySoon = false;

  if (config.offerAlertsEnabled) {
    await checkProvider(alert, now);
    const devices = alert.userId ? (await sendableDevices(alert.companyId, [alert.userId])).filter(device => device.capabilities.notifications !== 'denied') : [];
    const openedOn = new Map(alert.devices.map(device => [String(device.pushDeviceId), device.openedAt]));
    const quiet = devices.filter(device => {
      const opened = openedOn.get(String(device._id));
      return !opened || now.getTime() - opened.getTime() >= OPEN_PAUSE_MS;
    });
    const result = quiet.length ? await ring(alert, quiet) : { accepted: false, retry: false };
    retrySoon = result.retry && !result.accepted;
    const everReached = result.accepted || quiet.length < devices.length || alert.devices.some(device => device.ticketAcceptedAt || device.openedAt);
    // A short outage is retried first. Without any usable phone the assigner is told at once.
    if (!everReached && (!retrySoon || now.getTime() - offered >= OPEN_PAUSE_MS)) await tellAssigner(alert, assignment, 'unreachable');
  }
  if (now >= half && !alert.unreachableSentAt) await tellAssigner(alert, assignment, 'no_response');

  const times = [alert.expiresAt, ...upcoming, ...(half > now ? [half] : []), ...(retrySoon ? [new Date(now.getTime() + RETRY_MS)] : [])];
  await release(alert, 'active', new Date(Math.min(...times.map(time => time.getTime()))));
  hintOfferProgress(alert);
}

/** Clear the alert from every phone that may be showing it, except the one that answered. */
async function stop(alert: Alert): Promise<void> {
  const now = new Date();
  const owed = alert.devices.filter(device => device.attempts > 0 && !device.stopSentAt && String(device.pushDeviceId) !== alert.answeredDeviceId);
  let retry = false;
  if (config.offerAlertsEnabled && owed.length) {
    // A phone that signed out since then has removed its token, so nothing can be sent to it.
    const rows = await PushDevice.find({ _id: { $in: owed.map(device => device.pushDeviceId) }, companyId: alert.companyId, userId: alert.userId ?? '', status: 'active' });
    if (rows.length) {
      const results = await pushTransport().send(
        rows.map(row => offerStopMessage({ token: row.expoPushToken!, platform: row.platform, assignmentId: String(alert.assignmentId), seq: alert.seq, outcome: alert.closeReason ?? 'closed' }))
      );
      for (const [index, row] of rows.entries()) {
        if (results[index]!.kind === 'retry') retry = true;
        else await OfferAlert.updateOne({ _id: alert._id, 'devices.pushDeviceId': row._id }, { $set: { 'devices.$.stopSentAt': now } });
      }
    }
  }
  const again = retry && now.getTime() - (alert.closedAt ?? now).getTime() < STOP_WINDOW_MS;
  await release(alert, 'closing', again ? new Date(now.getTime() + RETRY_MS) : null, again ? {} : { state: 'closed' });
}

/** Process one due offer. Returns false when nothing is due. */
export async function dispatchOneOffer(): Promise<boolean> {
  const alert = await claim();
  if (!alert) return false;
  try {
    await runInCompany(alert, () => (alert.state === 'closing' ? stop(alert) : advance(alert)));
  } catch (err) {
    logger.error({ err, assignmentId: String(alert.assignmentId) }, 'offer alert failed');
    await OfferAlert.updateOne(
      { _id: alert._id, lockedBy: alert.lockedBy },
      { $set: { lockedBy: null, lockedUntil: null, nextActionAt: new Date(Date.now() + RETRY_MS), lastError: (err instanceof Error ? err.message : String(err)).slice(0, 300) } }
    );
  }
  return true;
}

let timer: NodeJS.Timeout | null = null;
let running = 0;
/** Offers are independent, so one slow request must not delay the others. */
const PARALLEL = 5;

export function startOfferDispatcher(): void {
  if (timer) return;
  const worker = async () => {
    running += 1;
    try {
      for (let guard = 0; guard < 50 && (await dispatchOneOffer()); guard += 1);
    } catch (err) {
      logger.error({ err }, 'offer dispatcher failed');
    } finally {
      running -= 1;
    }
  };
  timer = setInterval(() => {
    if (running < PARALLEL) void worker();
  }, POLL_MS);
  logger.info({ alerts: config.offerAlertsEnabled }, 'offer dispatcher started');
}

export function stopOfferDispatcher(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

whenNotificationsReady(startOfferDispatcher, stopOfferDispatcher);
