import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { NOTIFICATION_CATEGORIES, notificationMeta, readDestination, webPath } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { asyncHandler } from '../../core/http/async-handler';
import { combineFilters, cursorFilter, pageResult, readCursorPage } from '../../core/http/list-query';
import { sendData } from '../../core/http/respond';
import { authenticate } from '../../core/auth/authenticate';
import { enforceSupportReadOnly } from '../../core/auth/http';
import { validate, zObjectId } from '../../core/validation/validate';
import { Notification, type NotificationDoc } from '../access/models';
import { hintUser, registerNotificationConsumer } from './consumer';
import { getPreferences, preferencePatch, updatePreferences } from './preferences';

registerNotificationConsumer();

export const notificationsRouter = Router();
export const notificationRouteRegistry: { method: string; path: string; permission: string }[] = [];

function mount(method: 'get' | 'post' | 'patch', path: string, handlers: RequestHandler[]): void {
  notificationRouteRegistry.push({ method: method.toUpperCase(), path: `/api/v1${path}`, permission: 'authenticated' });
  notificationsRouter[method](path, authenticate, enforceSupportReadOnly, ...handlers);
}

function recipient(req: Request): string {
  if (!req.auth?.companyId) throw AppError.forbidden('Notifications belong to a company account');
  return req.auth.userId;
}

const idParams = validate({ params: z.object({ id: zObjectId }).strict() });

/** The only definition of what the inbox shows. List, count and read-all all use it. */
const visible = (userId: string) => ({ userId, inApp: { $ne: false } });
const unread = (userId: string) => ({ ...visible(userId), readAt: null });

function view(row: NotificationDoc & { _id: unknown }) {
  const meta = notificationMeta(row.type);
  const destination = row.destination ? readDestination(row.destination) : null;
  return {
    id: String(row._id),
    type: row.type,
    category: row.category ?? meta.category,
    priority: row.priority ?? meta.priority,
    title: row.title,
    body: row.body,
    link: destination ? webPath(destination) : (row.link ?? null),
    destination,
    readAt: row.readAt ?? null,
    createdAt: row.createdAt
  };
}

mount('get', '/notifications', [
  validate({
    query: z
      .object({
        limit: z.string().optional(),
        cursor: z.string().optional(),
        paginated: z.string().optional(),
        unread: z.enum(['0', '1']).optional(),
        category: z.enum(NOTIFICATION_CATEGORIES).optional()
      })
      .passthrough()
  }),
  asyncHandler(async (req, res) => {
    if (!req.auth?.companyId) {
      sendData(res, []);
      return;
    }
    const page = readCursorPage(req.query as Record<string, unknown>);
    const filter = combineFilters(
      req.query.unread === '1' ? unread(req.auth.userId) : visible(req.auth.userId),
      typeof req.query.category === 'string' ? { category: req.query.category } : undefined,
      cursorFilter(page.cursor)
    );
    const rows = await Notification.find(filter).sort({ createdAt: -1, _id: -1 }).limit(page.paginated ? page.limit + 1 : 50);
    if (!page.paginated) {
      sendData(res, rows.map(view));
      return;
    }
    const paged = pageResult(rows, page.limit);
    sendData(res, paged.items.map(view), { nextCursor: paged.nextCursor, hasMore: paged.hasMore, limit: page.limit });
  })
]);

mount('get', '/notifications/unread-count', [
  asyncHandler(async (req, res) => {
    sendData(res, { unread: req.auth?.companyId ? await Notification.countDocuments(unread(req.auth.userId)) : 0 });
  })
]);

mount('get', '/notifications/preferences', [
  asyncHandler(async (req, res) => {
    sendData(res, await getPreferences(recipient(req)));
  })
]);

mount('patch', '/notifications/preferences', [
  validate({ body: preferencePatch }),
  asyncHandler(async (req, res) => {
    sendData(res, await updatePreferences(recipient(req), req.body));
  })
]);

mount('post', '/notifications/read-all', [
  validate({ body: z.object({ category: z.enum(NOTIFICATION_CATEGORIES).optional() }).strict().optional() }),
  asyncHandler(async (req, res) => {
    const userId = recipient(req);
    const category = (req.body as { category?: string } | undefined)?.category;
    await Notification.updateMany({ ...unread(userId), ...(category ? { category } : {}) }, { $set: { readAt: new Date(), readSource: 'inbox' } });
    hintUser(userId, 'notification.changed', {});
    sendData(res, { ok: true });
  })
]);

mount('get', '/notifications/:id', [
  idParams,
  asyncHandler(async (req, res) => {
    const row = await Notification.findOne({ ...visible(recipient(req)), _id: req.params.id });
    if (!row) throw AppError.notFound();
    sendData(res, view(row));
  })
]);

mount('post', '/notifications/:id/read', [
  idParams,
  validate({ body: z.object({ source: z.enum(['inbox', 'push']).optional() }).strict().optional() }),
  asyncHandler(async (req, res) => {
    const userId = recipient(req);
    const source = (req.body as { source?: 'inbox' | 'push' } | undefined)?.source ?? 'inbox';
    const now = new Date();
    const own = { _id: req.params.id, userId };
    // Opening from a push is recorded even when the item was already read in the inbox.
    if (source === 'push') await Notification.updateOne({ ...own, openedFromPushAt: null }, { $set: { openedFromPushAt: now } });
    const changed = await Notification.updateOne({ ...own, readAt: null }, { $set: { readAt: now, readSource: source } });
    const row = await Notification.findOne(own);
    if (!row) throw AppError.notFound();
    if (changed.modifiedCount) hintUser(userId, 'notification.changed', { id: String(row._id) });
    sendData(res, { id: String(row._id), readAt: row.readAt });
  })
]);
