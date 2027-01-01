import { withTransaction } from '../../core/db/transaction';
import { runAsSystem } from '../../core/db/tenant-context';
import { AppError } from '../../core/errors';
import { AuditLog } from '../../core/audit/audit.model';
import { OutboxEvent } from '../../core/outbox/outbox.model';
import { Company, Notification } from '../access/models';
import type { Principal } from '../access/principal';
import { PushDelivery } from './push.models';
import { isStillRelevant } from './relevance';

const LIMIT = 100;
const REQUEUE_WINDOW_MS = 60 * 60_000;

/**
 * Events that exhausted their attempts and pushes that ended without being sent. Shows
 * identifiers and error codes only: no titles, bodies, tokens or recipients.
 */
export async function listDeadLetters(query: { kind: 'events' | 'pushes'; companyId?: string; type?: string }): Promise<unknown> {
  const filter = { ...(query.companyId ? { companyId: query.companyId } : {}), ...(query.type ? { type: query.type } : {}) };
  const names = async (ids: unknown[]) => new Map((await Company.find({ _id: { $in: ids } }).select('tradingName')).map(row => [String(row._id), row.tradingName]));
  if (query.kind === 'events') {
    const where = { ...filter, status: 'dead' };
    const [rows, total, oldest] = await Promise.all([OutboxEvent.find(where).sort({ _id: -1 }).limit(LIMIT), OutboxEvent.countDocuments(where), OutboxEvent.findOne(where).sort({ _id: 1 }).select('createdAt')]);
    const companies = await names(rows.map(row => row.companyId));
    return {
      total,
      oldestAt: oldest?.createdAt ?? null,
      items: rows.map(row => ({ id: String(row._id), companyId: String(row.companyId), companyName: companies.get(String(row.companyId)) ?? null, type: row.type, attempts: row.attempts, error: row.lastError, createdAt: row.createdAt, canRequeue: true }))
    };
  }
  const where = { ...filter, status: { $in: ['failed', 'expired'] } };
  const [rows, total, oldest] = await Promise.all([PushDelivery.find(where).sort({ _id: -1 }).limit(LIMIT), PushDelivery.countDocuments(where), PushDelivery.findOne(where).sort({ _id: 1 }).select('createdAt')]);
  const companies = await names(rows.map(row => row.companyId));
  return {
    total,
    oldestAt: oldest?.createdAt ?? null,
    items: rows.map(row => ({
      id: String(row._id),
      companyId: String(row.companyId),
      companyName: companies.get(String(row.companyId)) ?? null,
      type: row.type,
      status: row.status,
      attempts: row.attempts,
      error: row.errorCode ?? row.reason,
      createdAt: row.createdAt,
      canRequeue: !row.requeuedAt && row.reason !== 'invalid_device'
    }))
  };
}

export async function requeueDeadLetter(principal: Principal, kind: 'events' | 'pushes', id: string): Promise<unknown> {
  return withTransaction(async session => {
    let companyId: unknown;
    let type: string;
    if (kind === 'events') {
      const row = await OutboxEvent.findOneAndUpdate({ _id: id, status: 'dead' }, { $set: { status: 'pending', attempts: 0, nextAttemptAt: null, lastError: null } }, { session });
      if (!row) throw new AppError('BUSINESS_RULE', 'Only a dead event can be requeued');
      companyId = row.companyId;
      type = row.type;
    } else {
      const row = await PushDelivery.findOne({ _id: id, status: { $in: ['failed', 'expired'] }, requeuedAt: null, reason: { $ne: 'invalid_device' } }).session(session);
      if (!row) throw new AppError('BUSINESS_RULE', 'This push cannot be requeued. A push can be requeued once, and only while its phone is registered.');
      const wanted = await runAsSystem(row.companyId, 'push.requeue', async () => {
        const notification = await Notification.findById(row.notificationId).session(session);
        return Boolean(notification && !notification.readAt && (await isStillRelevant(notification, session)));
      });
      if (!wanted) throw new AppError('BUSINESS_RULE', 'This push is no longer needed');
      const now = new Date();
      await PushDelivery.updateOne(
        { _id: row._id, status: row.status, requeuedAt: null },
        { $set: { status: 'queued', attempts: 0, reason: null, errorCode: null, ticketId: null, nextAttemptAt: now, requeuedAt: now, sendDeadlineAt: new Date(now.getTime() + REQUEUE_WINDOW_MS), deleteAt: null } },
        { session }
      );
      companyId = row.companyId;
      type = row.type;
    }
    // Written directly: a platform operator has no tenant context, but the entry belongs to the company.
    await AuditLog.create(
      [{ companyId, actor: { type: 'platform', id: principal.userId, label: principal.label }, action: 'notification.requeue', entityType: kind === 'events' ? 'outbox_event' : 'push_delivery', entityId: id, after: { type }, at: new Date() }] as any,
      { session }
    );
    return { id, status: 'queued' };
  });
}
