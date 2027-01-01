import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { PermissionKey } from '@vsp/shared';
import { authenticate } from '../../core/auth/authenticate';
import { enforceSupportReadOnly, rateLimit, requirePermission } from '../../core/auth/http';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';
import { validate, zObjectId } from '../../core/validation/validate';
import { receiptBody, recordOfferReceipt } from '../offers/offers';
import '../offers/offer-dispatcher';
import { listDeadLetters, requeueDeadLetter } from './dead-letters';
import { capabilitiesSchema, confirmDevice, confirmTestAlert, currentDevice, deviceView, registerBody, registerDevice, sendTestAlert, unregisterDevice, updateCapabilities } from './devices';
import { notificationRouteRegistry } from './notifications.routes';
import './push-dispatcher';

export const pushRouter = Router();

function mount(method: 'get' | 'post' | 'patch' | 'delete', path: string, permission: 'public' | 'authenticated' | PermissionKey, handlers: RequestHandler[]): void {
  notificationRouteRegistry.push({ method: method.toUpperCase(), path: `/api/v1${path}`, permission });
  const guards: RequestHandler[] = permission === 'public' ? [] : [authenticate, enforceSupportReadOnly];
  if (permission !== 'public' && permission !== 'authenticated') guards.push(requirePermission(permission));
  pushRouter[method](path, ...guards, ...handlers);
}

const limited = (req: Request, action: string, count: number) => rateLimit(`push:${action}:${req.auth?.userId ?? req.ip}`, count);
const nonceBody = validate({ body: z.object({ nonce: z.string().min(20).max(100) }).strict() });

mount('get', '/push/devices/current', 'authenticated', [
  asyncHandler(async (req, res) => {
    const device = await currentDevice(req.auth!);
    sendData(res, device ? deviceView(device) : null);
  })
]);

mount('post', '/push/devices', 'authenticated', [
  validate({ body: registerBody }),
  asyncHandler(async (req, res) => {
    limited(req, 'register', 30);
    sendData(res, await registerDevice(req.auth!, req.body));
  })
]);

mount('post', '/push/devices/confirm', 'authenticated', [
  nonceBody,
  asyncHandler(async (req, res) => {
    limited(req, 'confirm', 30);
    sendData(res, await confirmDevice(req.auth!, req.body.nonce));
  })
]);

mount('patch', '/push/devices/current', 'authenticated', [
  validate({ body: z.object({ capabilities: capabilitiesSchema }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await updateCapabilities(req.auth!, req.body.capabilities)))
]);

mount('delete', '/push/devices/current', 'authenticated', [
  asyncHandler(async (req, res) => {
    await unregisterDevice(req.auth!);
    sendData(res, { ok: true });
  })
]);

mount('post', '/push/test', 'authenticated', [
  asyncHandler(async (req, res) => {
    limited(req, 'test', 10);
    sendData(res, await sendTestAlert(req.auth!));
  })
]);

mount('post', '/push/test/confirm', 'authenticated', [nonceBody, asyncHandler(async (req, res) => sendData(res, await confirmTestAlert(req.auth!, req.body.nonce)))]);

// Called by the Android alert service while VSP is closed, so there is no login to present.
mount('post', '/push/offer-receipts', 'public', [
  validate({ body: receiptBody }),
  asyncHandler(async (req, res) => {
    limited(req, 'receipt', 300);
    await recordOfferReceipt(req.body);
    sendData(res, { ok: true });
  })
]);

const kindParam = z.enum(['events', 'pushes']);
mount('get', '/platform/notification-failures', 'platform.jobs', [
  validate({ query: z.object({ kind: kindParam, companyId: zObjectId.optional(), type: z.string().max(80).optional() }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await listDeadLetters(req.query as never)))
]);
mount('post', '/platform/notification-failures/:kind/:id/requeue', 'platform.jobs', [
  validate({ params: z.object({ kind: kindParam, id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await requeueDeadLetter(req.auth!, req.params.kind as 'events' | 'pushes', String(req.params.id))))
]);
