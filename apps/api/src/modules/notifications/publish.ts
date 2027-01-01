import { Types, type ClientSession } from 'mongoose';
import type { NotificationDestination, NotificationPriority, NotificationType, PermissionKey } from '@vsp/shared';
import { requireTenantContext } from '../../core/db/tenant-context';
import { writeOutbox } from '../../core/outbox/outbox';

export const PUBLISH_EVENT = 'notification.publish';

export interface PublishInput {
  type: NotificationType;
  /** Identifies the business event. The same key never notifies the same person twice. */
  dedupKey: string;
  userIds: Array<Types.ObjectId | string>;
  /** The person who caused the event. They are not told about their own action. */
  actorId?: Types.ObjectId | string | null;
  title: string;
  body: string;
  destination: NotificationDestination;
  subjectKey?: string;
  /** Recipients must still hold one of these when the item is created and when it is pushed. */
  requires?: PermissionKey[];
  context?: Record<string, unknown>;
  announcementId?: Types.ObjectId | string;
  /** Overrides the catalog priority for this event, for example a document that expires tomorrow. */
  priority?: NotificationPriority;
}

export interface PublishPayload {
  type: NotificationType;
  dedupKey: string;
  userIds: string[];
  title: string;
  body: string;
  destination: NotificationDestination;
  subjectKey: string | null;
  requires: PermissionKey[] | null;
  context: Record<string, unknown> | null;
  announcementId: string | null;
  priority?: NotificationPriority | null;
}

/**
 * Record a notification in the outbox inside the business transaction. Recipients are fixed
 * here, so a later role change cannot widen who learns about this event. The consumer writes
 * inbox rows and push deliveries after commit.
 */
export async function publishNotification(session: ClientSession, input: PublishInput): Promise<void> {
  const actor = input.actorId ? String(input.actorId) : null;
  const userIds = [...new Set(input.userIds.map(String))].filter(id => Types.ObjectId.isValid(id) && id !== actor);
  if (userIds.length === 0) return;
  const payload: PublishPayload = {
    type: input.type,
    dedupKey: input.dedupKey,
    userIds,
    title: input.title.slice(0, 120),
    body: input.body.slice(0, 500),
    destination: input.destination,
    subjectKey: input.subjectKey ?? null,
    requires: input.requires ?? null,
    context: input.context ?? null,
    announcementId: input.announcementId ? String(input.announcementId) : null,
    priority: input.priority ?? null
  };
  await writeOutbox(session, [{ companyId: requireTenantContext().companyId, type: PUBLISH_EVENT, payload }]);
}
