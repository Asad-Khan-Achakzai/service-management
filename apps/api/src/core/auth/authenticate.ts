import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserStatus } from '@vsp/shared';
import { config } from '../../config/env';
import { AppError } from '../../core/errors';
import { hashSecret } from '../../modules/access/crypto';
import { Company, Role, Session, SupportAccess, User } from '../../modules/access/models';
import type { Principal } from '../../modules/access/principal';
import { SUPPORT_VIEW_PERMISSIONS } from '../../modules/access/auth.service';
import { runWithTenant } from '../db/tenant-context';
import { SUPPORT_COOKIE_NAME, bindPrincipal } from './http';

const seenAt = new Map<string, number>();

function readToken(req: Request): { token: string; kind: 'browser' | 'access' } | null {
  const header = req.header('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) {
    const token = header.slice(7).trim();
    if (token) return { token, kind: 'access' };
  }
  const cookie = req.cookies?.[config.sessionCookieName];
  if (typeof cookie === 'string' && cookie) return { token: cookie, kind: 'browser' };
  return null;
}

export async function loadPrincipal(req: Request): Promise<Principal> {
  const presented = readToken(req);
  if (!presented) throw AppError.unauthenticated();

  const session = await Session.findOne({ tokenHash: hashSecret(presented.token), kind: presented.kind });
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
    throw AppError.unauthenticated();
  }

  const user = await User.findById(session.userId);
  if (!user || user.status !== UserStatus.Active) {
    throw AppError.unauthenticated('Session is no longer valid');
  }

  const now = Date.now();
  const last = seenAt.get(String(session._id)) ?? 0;
  if (now - last > 60_000) {
    seenAt.set(String(session._id), now);
    await Session.updateOne({ _id: session._id }, { $set: { lastSeenAt: new Date() } });
  }

  const supportHeader = req.header('x-support-access');
  const supportCookie = typeof req.cookies?.[SUPPORT_COOKIE_NAME] === 'string' ? req.cookies[SUPPORT_COOKIE_NAME] : '';
  const supportToken = supportHeader || supportCookie;
  let support: Principal['supportAccessId'];
  let supportCompanyId = session.companyId;
  let supportReadOnly = false;

  if (user.realm === 'platform' && supportToken) {
    const access = await SupportAccess.findById(supportToken);
    const active =
      !!access &&
      String(access.requesterId) === String(user._id) &&
      access.status === 'approved' &&
      !!access.expiresAt &&
      access.expiresAt.getTime() > Date.now();
    if (!active) {
      // An explicit header is a request to use that grant. A stale cookie must not lock the platform session.
      if (supportHeader) throw new AppError('FORBIDDEN', 'Support access is not active');
    } else if (access) {
      support = String(access._id);
      supportCompanyId = access.companyId;
      supportReadOnly = true;
    }
  }

  let permissions = new Set<string>(user.permissionKeys ?? []);
  let rank = 0;
  let isOwner = false;
  let assignableRoleIds: string[] = [];
  let roleId: string | null = user.roleId ? String(user.roleId) : null;

  if (user.realm === 'company') {
    const company = await Company.findById(user.companyId);
    if (!company || company.status === 'suspended' || company.status === 'deactivated') {
      throw new AppError('COMPANY_SUSPENDED', 'This company cannot be accessed');
    }
    if (company.sessionGeneration !== session.sessionGeneration) {
      throw AppError.unauthenticated('Session is no longer valid');
    }
    const role = user.roleId
      ? await runWithTenant(
          {
            companyId: user.companyId!,
            actor: { type: 'user', id: String(user._id), label: user.email || user.name }
          },
          async () => Role.findById(user.roleId)
        )
      : null;
    if (!role) throw AppError.unauthenticated('Session is no longer valid');
    permissions = new Set(role.permissionKeys);
    rank = role.rank;
    isOwner = role.isOwnerRole;
    assignableRoleIds = role.assignableRoleIds.map(id => String(id));
    roleId = String(role._id);
  }

  if (supportReadOnly) {
    permissions = new Set([...permissions, ...SUPPORT_VIEW_PERMISSIONS]);
  }

  return {
    userId: String(user._id),
    realm: user.realm,
    companyId: supportCompanyId,
    roleId,
    permissions,
    rank,
    isOwner,
    assignableRoleIds,
    sessionId: String(session._id),
    sessionGeneration: session.sessionGeneration,
    pendingChallenge: session.pendingChallenge,
    supportReadOnly,
    supportAccessId: support,
    label: user.email || user.name
  };
}

export const authenticate: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  loadPrincipal(req)
    .then(principal => bindPrincipal(req, principal, next))
    .catch(next);
};
