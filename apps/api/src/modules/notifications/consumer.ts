import type { ClientSession, Types } from 'mongoose';
import { UserStatus, isVisibleInApp, notificationMeta, pushDecision, webPath, type NotificationPreferences } from '@vsp/shared';
import { config } from '../../config/env';
import { requireTenantContext, runAsSystem } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { isDuplicateKeyError } from '../../core/errors';
import { registerDurableConsumer } from '../../core/outbox/relay';
import { hub } from '../../core/realtime/hub';
import { Company, Notification, User } from '../access/models';
import { sendableDevices } from './devices';
import { loadPreferences } from './preferences';
import { PUBLISH_EVENT, type PublishPayload } from './publish';
import { PushDelivery, WAITING } from './push.models';
import { stillPermitted } from './recipients';
import { isStillRelevant } from './relevance';

export const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const NOTIFICATION_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

interface Created {
  id: string;
  userId: string;
  visible: boolean;
}

/** Plan one push per registered phone, in the transaction that creates the inbox items. */
async function queueDeliveries(session: ClientSession, payload: PublishPayload, created: Created[], preferences: Map<string, NotificationPreferences>): Promise<void> {
  const meta = notificationMeta(payload.type);
  if (!config.pushEnabled || !meta.push || !created.length) return;
  const { companyId } = requireTenantContext();
  const devices = await sendableDevices(companyId, created.map(row => row.userId), session);
  if (!devices.length) return;
  const now = new Date();
  const company = await Company.findById(companyId).select('timezone').session(session);
  const rows = devices.map(device => {
    const decision = pushDecision(payload.type, preferences.get(device.userId)!, now, company?.timezone ?? 'UTC');
    // Time spent waiting for quiet hours to end does not use up the sending window.
    const from = decision.action === 'hold' ? decision.until : now;
    return {
      companyId,
      notificationId: created.find(row => row.userId === device.userId)!.id,
      pushDeviceId: device._id,
      userId: device.userId,
      type: payload.type,
      subjectKey: payload.subjectKey,
      status: decision.action === 'send' ? 'queued' : decision.action === 'hold' ? 'held' : 'skipped',
      reason: decision.action === 'skip' ? decision.reason : null,
      nextAttemptAt: decision.action === 'send' ? now : decision.action === 'hold' ? decision.until : null,
      sendDeadlineAt: new Date(from.getTime() + meta.pushTtlMinutes * 60_000),
      deleteAt: decision.action === 'skip' ? new Date(now.getTime() + DELIVERY_RETENTION_MS) : null
    };
  });
  await PushDelivery.create(rows as any, { session, ordered: true });
}

async function createRows(session: ClientSession, payload: PublishPayload): Promise<Created[]> {
  const { companyId } = requireTenantContext();
  if (!(await isStillRelevant(payload, session))) return [];
  const users = await User.find({ _id: { $in: payload.userIds }, companyId, status: UserStatus.Active }).select('_id').session(session);
  const userIds = await stillPermitted(session, users.map(user => String(user._id)), payload.requires);
  const preferences = await loadPreferences(userIds, session);
  const meta = notificationMeta(payload.type);
  const created: Created[] = [];
  for (const userId of userIds) {
    const visible = isVisibleInApp(payload.type, preferences.get(userId)!);
    const result = await Notification.updateOne(
      { userId, dedupKey: payload.dedupKey },
      {
        $setOnInsert: {
          type: payload.type,
          category: meta.category,
          priority: payload.priority ?? meta.priority,
          title: payload.title,
          body: payload.body,
          destination: payload.destination,
          // Mobile builds released before structured destinations still read `link`.
          link: webPath(payload.destination),
          inApp: visible,
          readAt: null,
          subjectKey: payload.subjectKey,
          requires: payload.requires,
          context: payload.context,
          announcementId: payload.announcementId,
          deleteAt: new Date(Date.now() + NOTIFICATION_RETENTION_MS)
        }
      },
      { upsert: true, session }
    );
    if (result.upsertedId) created.push({ id: String(result.upsertedId), userId, visible });
  }
  await queueDeliveries(session, payload, created, preferences);
  return created;
}

/** Write inbox rows for one published event. Safe to repeat: existing rows are left untouched. */
export async function deliverNotification(payload: PublishPayload): Promise<number> {
  let created: Created[] = [];
  for (let attempt = 1; ; attempt += 1) {
    try {
      created = await withTransaction(session => createRows(session, payload));
      break;
    } catch (err) {
      // Another process inserted the same row first. Running again sees it and skips it.
      if (!isDuplicateKeyError(err) || attempt >= 5) throw err;
    }
  }
  const { category } = notificationMeta(payload.type);
  for (const row of created) {
    if (row.visible) hintUser(row.userId, 'notification.created', { id: row.id, type: payload.type, category });
  }
  return created.length;
}

/** Tell one user's open browsers to refetch. Carries identifiers only, never notification text. */
export function hintUser(userId: string, type: 'notification.created' | 'notification.changed', payload: Record<string, unknown>): void {
  hub.publish({
    id: `${type}:${String(payload.id ?? userId)}:${Date.now()}`,
    companyId: String(requireTenantContext().companyId),
    type,
    payload,
    audience: { userIds: [userId] }
  });
}

/** Settle everything about a subject that ended: items become read and unsent pushes are cancelled. */
export async function settleSubject(session: ClientSession | null, subjectKey: string): Promise<void> {
  await Notification.updateMany({ subjectKey, readAt: null }, { $set: { readAt: new Date(), readSource: 'system' } }, { session: session ?? undefined });
  await PushDelivery.updateMany(
    { companyId: requireTenantContext().companyId, subjectKey, status: { $in: WAITING } },
    { $set: { status: 'cancelled', reason: 'superseded', nextAttemptAt: null, deleteAt: new Date(Date.now() + DELIVERY_RETENTION_MS) } },
    { session: session ?? undefined }
  );
}

let registered = false;

export function registerNotificationConsumer(): void {
  if (registered) return;
  registered = true;
  registerDurableConsumer(
    PUBLISH_EVENT,
    async event => {
      await runAsSystem(event.companyId as Types.ObjectId, PUBLISH_EVENT, () => deliverNotification(event.payload as PublishPayload));
    },
    { internal: true }
  );
}
