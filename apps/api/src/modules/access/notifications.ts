import type { ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError } from '../../core/errors';
import { runAsSystem } from '../../core/db/tenant-context';
import { registerDurableConsumer } from '../../core/outbox/relay';
import { logger } from '../../core/logger';
import { registerJobHandler } from '../../core/queue/worker';
import { enqueueJob } from '../../core/queue/work-queue';
import { publishNotification, type PublishInput } from '../notifications/publish';
import { Notification, Role, User } from './models';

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

/** Notify the Company Admins, except the one who performed the action. */
export async function notifyOwners(session: ClientSession, companyId: Types.ObjectId, notice: Omit<PublishInput, 'userIds'>): Promise<void> {
  await publishNotification(session, { ...notice, userIds: await ownerUserIds(companyId, session) });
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

  // Events written before the notification catalog existed. New code uses `publishNotification`.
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
