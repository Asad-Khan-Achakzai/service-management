import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { PERMISSIONS, UserStatus, isSensitivePermission, type PermissionKey } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';
import { validate, zObjectId, zPagination } from '../../core/validation/validate';
import { hashRequest, runIdempotent } from '../../core/idempotency/idempotency';
import { authenticate } from '../../core/auth/authenticate';
import {
  clearSessionCookie,
  clearSupportCookie,
  enforceSupportReadOnly,
  requirePermission,
  setSessionCookie,
  setSupportCookie
} from '../../core/auth/http';
import { AuditLog } from '../../core/audit/audit.model';
import { User } from './models';
import { requireTenantContext } from '../../core/db/tenant-context';
import {
  acceptInvitation,
  changePassword,
  issueTokenPair,
  login,
  logout,
  me,
  requestPasswordReset,
  resetPassword,
  rotateRefreshToken
} from './auth.service';
import { cancelEmailChange, confirmEmailChange, requestEmailChange } from './email-change';
import { workspace } from './workspace';
import { listUserDevices, revokeDeviceAuth } from './session-revoke';
import {
  addOwner,
  actorFrom,
  createAccount,
  createRole,
  decideApproval,
  getUser,
  listApprovals,
  listAssignable,
  listRoles,
  listUsers,
  removeOwner,
  setUserPassword,
  setUserRole,
  setUserStatus,
  updateDelegation,
  updateRole,
  updateUser
} from './directory';
import {
  createCompany,
  createPlatformUser,
  decideSupport,
  enterSupport,
  getCompany,
  getSupportForRequester,
  listCompanies,
  listJobs,
  listPlatformUsers,
  listSupport,
  requestSupport,
  requeueJob,
  revokeSupport,
  setCompanyStatus,
  updateCompany,
  updateModules,
  updatePlatformUser,
  updateSettings
} from './company-admin';
import { registerAccessRuntime } from './notifications';

registerAccessRuntime();

const loginBody = z
  .object({
    email: z.string().email().max(200).optional(),
    identifier: z.string().min(1).max(200).optional(),
    portal: z.enum(['platform', 'company']).optional(),
    companySlug: z.string().min(1).max(80).optional(),
    password: z.string().min(1).max(200)
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.email && !value.identifier) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: 'email is required' });
    }
  });

const forgotBody = z
  .object({
    email: z.string().email().max(200).optional(),
    identifier: z.string().min(1).max(200).optional(),
    portal: z.enum(['platform', 'company']).optional(),
    companySlug: z.string().min(1).max(80).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.email && !value.identifier) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: 'email is required' });
    }
  });

const accountBody = z
  .object({
    name: z.string().min(1).max(120),
    email: z.string().email().optional(),
    phone: z.string().min(3).max(30).optional(),
    roleId: zObjectId,
    password: z.string().min(10).max(200).optional()
  })
  .strict();

export interface AccessRoute {
  method: string;
  path: string;
  permission: string;
}

export const accessRouteRegistry: AccessRoute[] = [];

type Guard = 'public' | 'authenticated' | PermissionKey | PermissionKey[];

function mount(
  router: Router,
  method: 'get' | 'post' | 'patch' | 'delete',
  path: string,
  permission: Guard,
  handlers: RequestHandler[]
): void {
  accessRouteRegistry.push({
    method: method.toUpperCase(),
    path: `/api/v1${path}`,
    permission: Array.isArray(permission) ? permission.join('|') : permission
  });
  const guards = [];
  if (permission !== 'public') guards.push(authenticate);
  if (permission !== 'public') guards.push(enforceSupportReadOnly);
  if (permission !== 'public' && permission !== 'authenticated') guards.push(requirePermission(permission));
  router[method](path, ...guards, ...handlers);
}

function actor(req: Request) {
  if (!req.auth) throw AppError.unauthenticated();
  return actorFrom(req.auth);
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  if (typeof value !== 'string' || value.length === 0) throw new AppError('VALIDATION', 'Missing route parameter');
  return value;
}

function idempotencyKey(req: Request): string {
  const key = req.header('idempotency-key');
  if (!key || key.length > 200) throw new AppError('VALIDATION', 'Idempotency-Key is required');
  return key;
}

export const accessRouter = Router();

mount(accessRouter, 'post', '/auth/login', 'public', [
  validate({ body: loginBody }),
  asyncHandler(async (req, res) => {
    const { token, view } = await login({ ...req.body, userAgent: req.header('user-agent'), ip: req.ip }, 'browser');
    setSessionCookie(res, token);
    sendData(res, view);
  })
]);

mount(accessRouter, 'post', '/auth/token', 'public', [
  validate({
    body: z
      .object({
        email: z.string().email().max(200).optional(),
        identifier: z.string().min(1).max(200).optional(),
        portal: z.enum(['platform', 'company']).optional(),
        companySlug: z.string().min(1).max(80).optional(),
        password: z.string().min(1).max(200),
        deviceId: z.string().min(1).max(200)
      })
      .strict()
      .superRefine((value, ctx) => {
        if (!value.email && !value.identifier) {
          ctx.addIssue({ code: 'custom', path: ['email'], message: 'email is required' });
        }
      })
  }),
  asyncHandler(async (req, res) => {
    const pair = await issueTokenPair({ ...req.body, userAgent: req.header('user-agent'), ip: req.ip });
    sendData(res, pair);
  })
]);

mount(accessRouter, 'post', '/auth/token/refresh', 'public', [
  validate({
    body: z.object({ refreshToken: z.string().min(20), deviceId: z.string().min(1).max(200) }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await rotateRefreshToken(req.body.refreshToken, req.body.deviceId));
  })
]);

mount(accessRouter, 'post', '/auth/logout', 'authenticated', [
  asyncHandler(async (req, res) => {
    const { driverHasActiveService } = await import('../ops/tracking');
    if (await driverHasActiveService(req.auth!.userId)) {
      throw AppError.conflict('Finish or cancel the active service before signing out');
    }
    await logout(req.auth!);
    clearSessionCookie(res);
    clearSupportCookie(res);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'get', '/auth/me', 'authenticated', [
  asyncHandler(async (req, res) => {
    sendData(res, await me(req.auth!));
  })
]);

mount(accessRouter, 'get', '/auth/workspace', 'authenticated', [
  asyncHandler(async (req, res) => {
    sendData(res, await workspace(req.auth!));
  })
]);

mount(accessRouter, 'get', '/auth/devices', 'authenticated', [
  asyncHandler(async (req, res) => {
    sendData(res, await listUserDevices(req.auth!.userId));
  })
]);

mount(accessRouter, 'post', '/auth/devices/:deviceId/revoke', 'authenticated', [
  asyncHandler(async (req, res) => {
    await revokeDeviceAuth(req.auth!.userId, param(req, 'deviceId'));
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'get', '/users/:id/devices', 'users.manage', [
  asyncHandler(async (req, res) => {
    const user = await User.findById(param(req, 'id'));
    if (!user) throw AppError.notFound();
    sendData(res, await listUserDevices(String(user._id)));
  })
]);

mount(accessRouter, 'post', '/users/:id/devices/:deviceId/revoke', 'users.manage', [
  asyncHandler(async (req, res) => {
    const user = await User.findById(param(req, 'id'));
    if (!user) throw AppError.notFound();
    await revokeDeviceAuth(String(user._id), param(req, 'deviceId'));
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/auth/password/forgot', 'public', [
  validate({ body: forgotBody }),
  asyncHandler(async (req, res) => {
    const result = await requestPasswordReset({ ...req.body, ip: req.ip });
    sendData(res, { ok: true, devToken: result.devToken });
  })
]);

mount(accessRouter, 'post', '/auth/password/reset', 'public', [
  validate({ body: z.object({ token: z.string().min(20), password: z.string().min(10).max(200) }).strict() }),
  asyncHandler(async (req, res) => {
    await resetPassword(req.body.token, req.body.password);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/auth/password/change', 'authenticated', [
  validate({ body: z.object({ current: z.string().min(1), next: z.string().min(10).max(200) }).strict() }),
  asyncHandler(async (req, res) => {
    await changePassword(req.auth!, req.body.current, req.body.next);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/auth/email-change', 'authenticated', [
  validate({
    body: z
      .object({
        email: z.string().email().max(200),
        currentPassword: z.string().min(1).max(200),
        userId: zObjectId.optional()
      })
      .strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await requestEmailChange(req.auth!, { ...req.body, ip: req.ip }));
  })
]);

mount(accessRouter, 'post', '/auth/email-change/confirm', 'public', [
  validate({ body: z.object({ token: z.string().min(20) }).strict() }),
  asyncHandler(async (req, res) => {
    await confirmEmailChange(req.body.token, req.ip);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/auth/email-change/cancel', 'authenticated', [
  validate({ body: z.object({ userId: zObjectId.optional() }).strict() }),
  asyncHandler(async (req, res) => {
    await cancelEmailChange(req.auth!, req.body.userId);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/auth/invitations/accept', 'public', [
  validate({
    body: z.object({ token: z.string().min(20), name: z.string().min(1).max(120), password: z.string().min(10).max(200) }).strict()
  }),
  asyncHandler(async (req, res) => {
    await acceptInvitation(req.body.token, req.body.name, req.body.password);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'get', '/platform/companies', 'platform.companies', [
  asyncHandler(async (_req, res) => {
    sendData(res, await listCompanies());
  })
]);

mount(accessRouter, 'post', '/platform/companies', 'platform.companies', [
  validate({
    body: z
      .object({
        legalName: z.string().min(1).max(160),
        tradingName: z.string().min(1).max(160),
        slug: z.string().min(1).max(80).optional(),
        email: z.string().email().optional(),
        phone: z.string().max(30).optional(),
        address: z.string().max(300).optional(),
        currency: z.string().min(3).max(3).optional(),
        timezone: z.string().min(1).max(80).optional(),
        owner: z.object({
          name: z.string().min(1).max(120),
          email: z.string().email(),
          password: z.string().min(10).max(200),
          phone: z.string().max(30).optional()
        }).strict()
      })
      .strict()
  }),
  asyncHandler(async (req, res) => {
    const created = await createCompany(req.body, { id: req.auth!.userId, label: req.auth!.label });
    sendData(res, created, undefined, 201);
  })
]);

mount(accessRouter, 'get', '/platform/companies/:id', 'platform.companies', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => {
    sendData(res, await getCompany(param(req, 'id')));
  })
]);

mount(accessRouter, 'patch', '/platform/companies/:id', 'platform.companies', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({
      legalName: z.string().min(1).max(160).optional(),
      tradingName: z.string().min(1).max(160).optional(),
      email: z.string().email().nullable().optional(),
      phone: z.string().max(30).nullable().optional(),
      address: z.string().max(300).nullable().optional(),
      currency: z.string().length(3).optional(),
      timezone: z.string().min(1).max(80).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await updateCompany(param(req, 'id'), req.body, req.auth!.label));
  })
]);

mount(accessRouter, 'post', '/platform/companies/:id/status', 'platform.companies.status', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ status: z.enum(['draft', 'active', 'suspended', 'deactivated']) }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await setCompanyStatus(param(req, 'id'), req.body.status));
  })
]);

mount(accessRouter, 'post', '/platform/companies/:id/support-access', 'platform.support', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ reason: z.string().min(3).max(500) }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await requestSupport(param(req, 'id'), req.auth!.userId, req.body.reason), undefined, 201);
  })
]);

mount(accessRouter, 'get', '/platform/support-access', 'platform.support', [
  asyncHandler(async (_req, res) => {
    sendData(res, await listSupport());
  })
]);

mount(accessRouter, 'post', '/platform/support-access/:id/enter', 'platform.support', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => {
    const view = await enterSupport(param(req, 'id'), req.auth!.userId);
    const access = await getSupportForRequester(param(req, 'id'), req.auth!.userId);
    if (access.expiresAt) setSupportCookie(res, String(access._id), access.expiresAt);
    sendData(res, view);
  })
]);

mount(accessRouter, 'post', '/platform/support-access/leave', 'platform.support', [
  asyncHandler(async (_req, res) => {
    clearSupportCookie(res);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'post', '/platform/support-access/:id/revoke', 'platform.support', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => {
    sendData(res, await revokeSupport(param(req, 'id'), req.auth!.userId));
  })
]);

mount(accessRouter, 'get', '/platform/users', 'platform.users', [
  asyncHandler(async (_req, res) => sendData(res, await listPlatformUsers()))
]);

mount(accessRouter, 'post', '/platform/users', 'platform.users', [
  validate({
    body: z.object({
      name: z.string().min(1).max(120),
      email: z.string().email(),
      password: z.string().min(10).max(200),
      permissionKeys: z.array(z.string()).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await createPlatformUser(req.body), undefined, 201);
  })
]);

mount(accessRouter, 'patch', '/platform/users/:id', 'platform.users', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({
      name: z.string().min(1).max(120).optional(),
      status: z.enum(['active', 'suspended', 'deactivated']).optional(),
      permissionKeys: z.array(z.string()).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => {
    sendData(res, await updatePlatformUser(param(req, 'id'), req.body));
  })
]);

mount(accessRouter, 'get', '/platform/jobs', 'platform.jobs', [
  validate({ query: z.object({ status: z.string().optional() }).strict() }),
  asyncHandler(async (req, res) => {
    sendData(res, await listJobs(req.query.status as string | undefined));
  })
]);

mount(accessRouter, 'post', '/platform/jobs/:id/requeue', 'platform.jobs', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => {
    sendData(res, await requeueJob(param(req, 'id')));
  })
]);

mount(accessRouter, 'get', '/platform/audit-logs', 'platform.audit', [
  asyncHandler(async (_req, res) => {
    const rows = await AuditLog.find({ companyId: null }).sort({ at: -1 }).limit(100);
    sendData(res, rows);
  })
]);

mount(accessRouter, 'get', '/users', 'users.view', [
  validate({ query: zPagination.extend({ status: z.string().optional() }).strict() }),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as { page: number; limit: number; q?: string; status?: string };
    const result = await listUsers(query);
    sendData(res, result.rows, { page: query.page, limit: query.limit, total: result.total });
  })
]);

mount(accessRouter, 'get', '/users/:id', 'users.view', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await getUser(param(req, 'id'))))
]);

mount(accessRouter, 'post', '/invitations', ['users.invite', 'managers.create'], [
  validate({ body: accountBody.omit({ password: true }) }),
  asyncHandler(async (req, res) => {
    const result = await createAccount(actor(req), req.body);
    sendData(res, result, undefined, result.approval ? 202 : 201);
  })
]);

mount(accessRouter, 'patch', '/users/:id', 'users.manage', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({
      name: z.string().min(1).max(120).optional(),
      phone: z.string().min(3).max(30).nullable().optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await updateUser(actor(req), param(req, 'id'), req.body)))
]);

mount(accessRouter, 'post', '/users/:id/status', 'users.manage', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ status: z.enum([UserStatus.Active, UserStatus.Suspended, UserStatus.Deactivated]) }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await setUserStatus(actor(req), param(req, 'id'), req.body.status)))
]);

mount(accessRouter, 'post', '/users/:id/role', 'users.assign_role', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ roleId: zObjectId }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await setUserRole(actor(req), param(req, 'id'), req.body.roleId)))
]);

mount(accessRouter, 'post', '/users/:id/password', 'users.manage', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ password: z.string().min(10).max(200) }).strict()
  }),
  asyncHandler(async (req, res) => {
    await setUserPassword(actor(req), param(req, 'id'), req.body.password);
    sendData(res, { ok: true });
  })
]);

mount(accessRouter, 'get', '/roles', 'roles.view', [
  asyncHandler(async (_req, res) => sendData(res, await listRoles()))
]);

mount(accessRouter, 'get', '/roles/assignable', 'authenticated', [
  asyncHandler(async (req, res) => {
    if (!req.auth?.companyId) {
      sendData(res, []);
      return;
    }
    sendData(res, await listAssignable(actor(req)));
  })
]);

mount(accessRouter, 'post', '/roles', 'roles.manage', [
  validate({
    body: z.object({
      name: z.string().min(1).max(80),
      permissionKeys: z.array(z.string()).max(200),
      rank: z.number().int().min(1).max(99).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await createRole(actor(req), req.body), undefined, 201))
]);

mount(accessRouter, 'patch', '/roles/:id', 'roles.manage', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({
      name: z.string().min(1).max(80).optional(),
      permissionKeys: z.array(z.string()).max(200).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await updateRole(actor(req), param(req, 'id'), req.body)))
]);

mount(accessRouter, 'patch', '/roles/:id/delegation', 'roles.delegation.manage', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ rank: z.number().int().min(1).max(100), assignableRoleIds: z.array(zObjectId) }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await updateDelegation(actor(req), param(req, 'id'), req.body)))
]);

mount(accessRouter, 'post', '/owners', 'owners.manage', [
  validate({ body: accountBody.omit({ roleId: true }) }),
  asyncHandler(async (req, res) => {
    const result = await addOwner(actor(req), { ...req.body, roleId: 'ignored' });
    sendData(res, result, undefined, 201);
  })
]);

mount(accessRouter, 'delete', '/owners/:userId', 'owners.manage', [
  validate({ params: z.object({ userId: zObjectId }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await removeOwner(actor(req), param(req, 'userId'))))
]);

mount(accessRouter, 'get', '/permissions', ['roles.view', 'roles.manage'], [
  asyncHandler(async (_req, res) => {
    sendData(
      res,
      Object.entries(PERMISSIONS).map(([key, meta]) => ({ key, class: meta.class, sensitive: isSensitivePermission(key), description: meta.description }))
    );
  })
]);

mount(accessRouter, 'get', '/company/settings', 'settings.manage', [
  asyncHandler(async (_req, res) => {
    const { getCompany: load } = await import('./company-admin');
    sendData(res, await load(String(requireTenantContext().companyId)));
  })
]);

mount(accessRouter, 'patch', '/company/settings', 'settings.manage', [
  validate({
    body: z.object({
      managerCreation: z.enum(['not_allowed', 'owner_approval', 'allowed']).optional(),
      locale: z.string().min(2).max(10).optional(),
      timezone: z.string().min(1).max(80).optional(),
      currency: z.string().length(3).optional(),
      tradingName: z.string().min(1).max(160).optional(),
      phone: z.string().max(30).optional(),
      address: z.string().max(300).optional()
    }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await updateSettings(req.body)))
]);

mount(accessRouter, 'patch', '/company/modules', 'company.modules.manage', [
  validate({ body: z.object({ modules: z.record(z.boolean()) }).strict() }),
  asyncHandler(async (req, res) => sendData(res, await updateModules(req.body.modules)))
]);

mount(accessRouter, 'get', '/support-access', 'support_access.decide', [
  asyncHandler(async (_req, res) => sendData(res, await listSupport(String(requireTenantContext().companyId))))
]);

mount(accessRouter, 'post', '/support-access/:id/decide', 'support_access.decide', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ decision: z.enum(['approved', 'declined']) }).strict()
  }),
  asyncHandler(async (req, res) => sendData(res, await decideSupport(param(req, 'id'), req.auth!.userId, req.body.decision)))
]);

mount(accessRouter, 'post', '/support-access/:id/revoke', 'support_access.decide', [
  validate({ params: z.object({ id: zObjectId }).strict() }),
  asyncHandler(async (req, res) => {
    sendData(res, await revokeSupport(param(req, 'id'), req.auth!.userId, String(requireTenantContext().companyId)));
  })
]);

mount(accessRouter, 'get', '/approvals', 'authenticated', [
  validate({ query: z.object({ status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']).optional() }).strict() }),
  asyncHandler(async (req, res) => {
    if (!req.auth?.companyId) {
      sendData(res, []);
      return;
    }
    sendData(res, await listApprovals(actor(req), req.query.status as string | undefined));
  })
]);

mount(accessRouter, 'post', '/approvals/:id/decide', 'authenticated', [
  validate({
    params: z.object({ id: zObjectId }).strict(),
    body: z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().max(500).optional() }).strict()
  }),
  asyncHandler(async (req, res) => {
    const key = idempotencyKey(req);
    const result = await runIdempotent({ userId: req.auth!.userId, key }, hashRequest(req.body), async session => {
      const body = await decideApproval(actor(req), param(req, 'id'), req.body.decision, req.body.note, session);
      return { statusCode: 200, body };
    });
    sendData(res, result.body);
  })
]);

mount(accessRouter, 'get', '/audit-logs', 'audit.view', [
  asyncHandler(async (_req, res) => {
    const rows = await AuditLog.find({ companyId: requireTenantContext().companyId }).sort({ at: -1 }).limit(100);
    sendData(res, rows);
  })
]);
