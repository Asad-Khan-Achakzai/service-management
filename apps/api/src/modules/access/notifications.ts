import type { ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError } from '../../core/errors';
import { runAsSystem } from '../../core/db/tenant-context';
import { writeOutbox } from '../../core/outbox/outbox';
import { registerDurableConsumer } from '../../core/outbox/relay';
import { logger } from '../../core/logger';
import { registerJobHandler } from '../../core/queue/worker';
import { enqueueJob } from '../../core/queue/work-queue';
import { Notification, Role, User } from './models';

export interface NotificationInput {
  companyId: Types.ObjectId;
  userIds: Types.ObjectId[];
  type: string;
  title: string;
  body: string;
  link?: string;
}

/** Queue an in-app notification inside the business transaction. The consumer writes it after commit. */
export async function queueNotification(session: ClientSession, input: NotificationInput): Promise<void> {
  if (input.userIds.length === 0) return;
  await writeOutbox(session, [
    {
      companyId: input.companyId,
      type: 'access.notification',
      payload: {
        type: input.type,
        title: input.title,
        body: input.body,
        link: input.link ?? null,
        userIds: input.userIds.map(id => String(id))
      },
      audience: { userIds: input.userIds.map(id => String(id)) }
    }
  ]);
}

export async function ownerUserIds(companyId: Types.ObjectId, session?: ClientSession): Promise<Types.ObjectId[]> {
  const roleQuery = Role.findOne({ isOwnerRole: true });
  if (session) roleQuery.session(session);
  const ownerRole = await roleQuery;
  if (!ownerRole) return [];
  const userQuery = User.find({ companyId, roleId: ownerRole._id, status: 'active' }).select('_id');
  if (session) userQuery.session(session);
  const users = await userQuery;
  return users.map(user => user._id as Types.ObjectId);
}

export async function notifyOwners(
  session: ClientSession,
  companyId: Types.ObjectId,
  notice: Omit<NotificationInput, 'companyId' | 'userIds'>
): Promise<void> {
  const userIds = await ownerUserIds(companyId, session);
  await queueNotification(session, { companyId, userIds, ...notice });
}

export interface EmailInput {
  to: string;
  subject: string;
  text: string;
  companyId?: Types.ObjectId | null;
  dedupKey?: string;
}

export async function queueEmail(session: ClientSession | undefined, input: EmailInput): Promise<void> {
  await enqueueJob(
    {
      type: 'email.send',
      companyId: input.companyId ?? null,
      dedupKey: input.dedupKey,
      payload: { to: input.to, subject: input.subject, text: input.text }
    },
    session
  );
}

let registered = false;

export function registerAccessRuntime(): void {
  if (registered) return;
  registered = true;

  registerDurableConsumer('access.notification', async event => {
    const payload = (event.payload ?? {}) as {
      type?: string;
      title?: string;
      body?: string;
      link?: string | null;
      userIds?: string[];
    };
    const userIds = payload.userIds ?? [];
    await runAsSystem(event.companyId, 'access.notification', async () => {
      for (const userId of userIds) {
        try {
          await Notification.create({
            userId,
            type: payload.type ?? 'access.notice',
            title: payload.title ?? 'Notification',
            body: payload.body ?? '',
            link: payload.link ?? null,
            readAt: null,
            dedupKey: `${String(event._id)}:${userId}`
          });
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
        }
      }
    });
  });

  registerJobHandler('email.send', async payload => {
    const mail = payload as { to?: string; subject?: string };
    logger.info({ to: mail.to, subject: mail.subject }, 'email.send');
  });
}
