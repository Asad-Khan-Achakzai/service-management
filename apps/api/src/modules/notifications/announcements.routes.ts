import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { PermissionKey } from '@vsp/shared';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';
import { validate, zObjectId } from '../../core/validation/validate';
import { authenticate } from '../../core/auth/authenticate';
import { enforceSupportReadOnly, requirePermission } from '../../core/auth/http';
import { createAnnouncement, getAnnouncement, listAnnouncements, publishAnnouncement, updateAnnouncement, withdrawAnnouncement } from './announcements';
import { notificationHealth } from './health';

export const announcementsRouter = Router();
export const announcementRouteRegistry: { method: string; path: string; permission: string }[] = [];

function mount(method: 'get' | 'post' | 'patch', path: string, permission: PermissionKey, handlers: RequestHandler[]): void {
  announcementRouteRegistry.push({ method: method.toUpperCase(), path: `/api/v1${path}`, permission });
  announcementsRouter[method](path, authenticate, enforceSupportReadOnly, requirePermission(permission), ...handlers);
}

const idParams = validate({ params: z.object({ id: zObjectId }).strict() });
const body = z
  .object({
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(500),
    priority: z.enum(['normal', 'high']).optional(),
    audience: z.object({ kind: z.enum(['all', 'roles']), roleIds: z.array(zObjectId).max(50).optional() }).strict()
  })
  .strict();

function who(req: Request): string {
  return req.auth!.userId;
}

mount('get', '/notifications/health', 'announcements.manage', [asyncHandler(async (_req, res) => sendData(res, await notificationHealth()))]);
mount('get', '/announcements', 'announcements.manage', [asyncHandler(async (_req, res) => sendData(res, await listAnnouncements()))]);
mount('post', '/announcements', 'announcements.manage', [validate({ body }), asyncHandler(async (req, res) => sendData(res, await createAnnouncement(who(req), req.body), undefined, 201))]);
mount('get', '/announcements/:id', 'announcements.manage', [idParams, asyncHandler(async (req, res) => sendData(res, await getAnnouncement(String(req.params.id))))]);
mount('patch', '/announcements/:id', 'announcements.manage', [idParams, validate({ body }), asyncHandler(async (req, res) => sendData(res, await updateAnnouncement(String(req.params.id), req.body)))]);
mount('post', '/announcements/:id/publish', 'announcements.manage', [idParams, asyncHandler(async (req, res) => sendData(res, await publishAnnouncement(String(req.params.id), who(req))))]);
mount('post', '/announcements/:id/withdraw', 'announcements.manage', [idParams, asyncHandler(async (req, res) => sendData(res, await withdrawAnnouncement(String(req.params.id), who(req))))]);
