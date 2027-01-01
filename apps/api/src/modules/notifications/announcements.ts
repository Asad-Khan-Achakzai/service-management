import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { UserStatus } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { enqueueJob } from '../../core/queue/work-queue';
import { registerJobHandler } from '../../core/queue/worker';
import { Notification, Role, User } from '../access/models';
import { Announcement, type AnnouncementDoc } from './models';
import { publishNotification } from './publish';
import { PushDelivery, WAITING } from './push.models';
import { registerRelevance } from './relevance';

const PAGE = 200;

export interface AnnouncementInput {
  title: string;
  body: string;
  priority?: 'normal' | 'high';
  audience: { kind: 'all' | 'roles'; roleIds?: string[] };
}

function hashOf(input: { title: string; body: string; priority: string; audience: AnnouncementDoc['audience'] }): string {
  return createHash('sha256')
    .update(JSON.stringify({ title: input.title, body: input.body, priority: input.priority, audience: { kind: input.audience.kind, roleIds: input.audience.roleIds.map(String).sort() } }))
    .digest('hex');
}

function view(row: AnnouncementDoc) {
  return {
    id: String(row._id),
    title: row.title,
    body: row.body,
    priority: row.priority,
    audience: { kind: row.audience.kind, roleIds: row.audience.roleIds.map(String) },
    status: row.status,
    contentHash: row.contentHash,
    publishedAt: row.publishedAt ?? null,
    withdrawnAt: row.withdrawnAt ?? null,
    deliveredCount: row.deliveredCount,
    createdAt: row.createdAt ?? null
  };
}

async function audienceDoc(input: AnnouncementInput['audience']): Promise<AnnouncementDoc['audience']> {
  if (input.kind === 'all') return { kind: 'all', roleIds: [] };
  const roleIds = [...new Set(input.roleIds ?? [])];
  if (!roleIds.length) throw new AppError('VALIDATION', 'Choose at least one role');
  const roles = await Role.find({ _id: { $in: roleIds } }).select('_id');
  if (roles.length !== roleIds.length) throw new AppError('VALIDATION', 'One of the chosen roles does not exist');
  return { kind: 'roles', roleIds: roles.map(role => role._id as Types.ObjectId) };
}

async function snapshotAudience(audience: AnnouncementDoc['audience']): Promise<string[]> {
  const filter: Record<string, unknown> = { companyId: requireTenantContext().companyId, status: UserStatus.Active };
  if (audience.kind === 'roles') filter.roleId = { $in: audience.roleIds };
  const users = await User.find(filter).select('_id').sort({ _id: 1 });
  return users.map(user => String(user._id));
}

export async function listAnnouncements(): Promise<unknown[]> {
  const rows = await Announcement.find({}).sort({ createdAt: -1 }).limit(100);
  return rows.map(view);
}

export async function getAnnouncement(id: string): Promise<unknown> {
  const row = await Announcement.findById(id);
  if (!row) throw AppError.notFound();
  return view(row);
}

export async function createAnnouncement(actorId: string, input: AnnouncementInput): Promise<unknown> {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) throw new AppError('VALIDATION', 'Title and body are required');
  const audience = await audienceDoc(input.audience);
  const priority = input.priority ?? 'normal';
  return withTransaction(async session => {
    const [created] = await Announcement.create(
      [{ title, body, priority, audience, status: 'draft', contentHash: hashOf({ title, body, priority, audience }), createdBy: actorId }] as any,
      { session, ordered: true }
    );
    if (!created) throw new AppError('VALIDATION', 'The announcement could not be saved');
    await writeAudit(session, { action: 'announcement.create', entityType: 'announcement', entityId: String(created._id), after: { contentHash: created.contentHash } });
    return view(created);
  });
}

export async function updateAnnouncement(id: string, input: AnnouncementInput): Promise<unknown> {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) throw new AppError('VALIDATION', 'Title and body are required');
  const audience = await audienceDoc(input.audience);
  const priority = input.priority ?? 'normal';
  return withTransaction(async session => {
    const row = await Announcement.findById(id).session(session);
    if (!row) throw AppError.notFound();
    if (row.status !== 'draft') throw new AppError('BUSINESS_RULE', 'A published announcement cannot be changed');
    row.title = title;
    row.body = body;
    row.priority = priority;
    row.audience = audience;
    row.contentHash = hashOf({ title, body, priority, audience });
    await row.save({ session });
    await writeAudit(session, { action: 'announcement.update', entityType: 'announcement', entityId: id, after: { contentHash: row.contentHash } });
    return view(row);
  });
}

export async function publishAnnouncement(id: string, actorId: string): Promise<unknown> {
  return withTransaction(async session => {
    const row = await Announcement.findById(id).session(session);
    if (!row) throw AppError.notFound();
    if (row.status !== 'draft') throw new AppError('BUSINESS_RULE', 'Only a draft can be published');
    const audienceUserIds = await snapshotAudience(row.audience);
    row.status = 'publishing';
    row.publishedAt = new Date();
    row.publishedBy = actorId;
    row.audienceUserIds = audienceUserIds;
    row.fanoutCursor = 0;
    row.deliveredCount = 0;
    await row.save({ session });
    await enqueueJob({ type: 'announcements.fanout', companyId: row.companyId, dedupKey: `announce:${id}:0`, payload: { announcementId: id, cursor: 0 } }, session);
    await writeAudit(session, { action: 'announcement.publish', entityType: 'announcement', entityId: id, after: { contentHash: row.contentHash, audience: audienceUserIds.length } });
    return view(row);
  });
}

export async function withdrawAnnouncement(id: string, actorId: string): Promise<unknown> {
  return withTransaction(async session => {
    const row = await Announcement.findById(id).session(session);
    if (!row) throw AppError.notFound();
    if (row.status === 'draft' || row.status === 'withdrawn') throw new AppError('BUSINESS_RULE', 'Only a published announcement can be withdrawn');
    row.status = 'withdrawn';
    row.withdrawnAt = new Date();
    row.withdrawnBy = actorId;
    await row.save({ session });
    await Notification.updateMany({ announcementId: row._id }, { $set: { inApp: false } }, { session });
    const notes = await Notification.find({ announcementId: row._id }).select('_id').session(session);
    if (notes.length) {
      await PushDelivery.updateMany(
        { notificationId: { $in: notes.map(note => note._id) }, status: { $in: WAITING } },
        { $set: { status: 'cancelled', reason: 'announcement_withdrawn', nextAttemptAt: null } },
        { session }
      );
    }
    await writeAudit(session, { action: 'announcement.withdraw', entityType: 'announcement', entityId: id, after: { contentHash: row.contentHash } });
    return view(row);
  });
}

async function fanoutPage(announcementId: string, cursor: number): Promise<void> {
  await withTransaction(async session => {
    const row = await Announcement.findById(announcementId).session(session);
    if (!row || row.status === 'withdrawn' || row.status === 'draft') return;
    if (row.fanoutCursor !== cursor) return;
    const page = row.audienceUserIds.slice(cursor, cursor + PAGE);
    if (page.length) {
      await publishNotification(session, {
        type: 'announcement.published',
        dedupKey: `announcement:${announcementId}`,
        userIds: page,
        title: row.title,
        body: row.body,
        destination: { kind: 'inbox' },
        subjectKey: `announcement:${announcementId}`,
        announcementId,
        priority: row.priority,
        context: { announcementId }
      });
    }
    const next = cursor + page.length;
    row.fanoutCursor = next;
    row.deliveredCount = next;
    if (next >= row.audienceUserIds.length) row.status = 'published';
    await row.save({ session });
    if (next < row.audienceUserIds.length) {
      await enqueueJob(
        { type: 'announcements.fanout', companyId: row.companyId, dedupKey: `announce:${announcementId}:${next}`, payload: { announcementId, cursor: next } },
        session
      );
    }
  });
}

let registered = false;

export function registerAnnouncementRuntime(): void {
  if (registered) return;
  registered = true;
  registerJobHandler('announcements.fanout', async payload => {
    const data = payload as { announcementId?: string; cursor?: number };
    if (!data.announcementId) return;
    await fanoutPage(data.announcementId, data.cursor ?? 0);
  });
  registerRelevance(['announcement.published'], async (subject, session) => {
    const id = typeof subject.context?.announcementId === 'string' ? subject.context.announcementId : subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const query = Announcement.findById(id).select('status');
    const row = session ? await query.session(session) : await query;
    return row?.status === 'publishing' || row?.status === 'published';
  });
}

registerAnnouncementRuntime();

export async function fanoutAnnouncementForTest(announcementId: string, cursor = 0): Promise<void> {
  await fanoutPage(announcementId, cursor);
}
