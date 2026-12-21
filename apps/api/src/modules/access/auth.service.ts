import { Types } from 'mongoose';
import { CompanyStatus, UserStatus } from '@vsp/shared';
import { config } from '../../config/env';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { runWithTenant } from '../../core/db/tenant-context';
import { writeAudit } from '../../core/audit/audit';
import { Company, Invitation, RefreshToken, Role, Session, SupportAccess, User, type CompanyDoc, type UserDoc } from './models';
import type { Principal, PublicUser, SessionView } from './principal';
import { assertPasswordPolicy, dummyPasswordHash, hashPassword, hashSecret, newSecret, verifyPassword } from './crypto';
import { normalizeEmail, normalizePhone } from './phone';
import { queueEmail } from './notifications';
import { devOnly, rateLimit } from '../../core/auth/http';

const INVALID = 'Invalid credentials';
const RESET_TTL_MS = 60 * 60 * 1000;

export function publicUser(user: UserDoc & { _id: unknown }): PublicUser {
  return {
    id: String(user._id),
    realm: user.realm,
    companyId: user.companyId ? String(user.companyId) : null,
    name: user.name,
    email: user.email ?? null,
    pendingEmail: user.pendingEmail ?? null,
    phone: user.phone ?? null,
    roleId: user.roleId ? String(user.roleId) : null,
    status: user.status,
    ...(user.realm === 'platform' ? { permissionKeys: user.permissionKeys ?? [] } : {})
  };
}

/** View keys so the support session can open company screens. Writes are still rejected by the API. */
export const SUPPORT_VIEW_PERMISSIONS = [
  'services.create',
  'dispatch.assign',
  'customers.manage',
  'catalogue.manage',
  'employees.manage',
  'attendance.view',
  'tracking.view',
  'fleet.manage',
  'finance.reports.view',
  'expenses.create',
  'finance.settlements.view',
  'finance.partners.manage',
  'assets.manage',
  'users.view',
  'roles.view',
  'audit.view'
];

export async function sessionView(user: UserDoc & { _id: unknown }, support: SessionView['support'] = null): Promise<SessionView> {
  if (user.realm === 'platform') {
    return {
      user: publicUser(user),
      permissions: support ? SUPPORT_VIEW_PERMISSIONS : (user.permissionKeys ?? []),
      assignableRoles: [],
      company: support ? await companyView(support.companyId) : null,
      support,
      pendingChallenge: null
    };
  }

  const company = await Company.findById(user.companyId);
  const role = user.roleId ? await Role.findById(user.roleId) : null;
  let assignableRoles: SessionView['assignableRoles'] = [];
  if (role && role.assignableRoleIds.length > 0) {
    const roles = await Role.find({ _id: { $in: role.assignableRoleIds } }).select('name rank');
    assignableRoles = roles.map(item => ({ id: String(item._id), name: item.name, rank: item.rank }));
  }
  return {
    user: publicUser(user),
    permissions: role?.permissionKeys ?? [],
    assignableRoles,
    company: company ? companyJson(company, String(company._id)) : null,
    support: null,
    pendingChallenge: null
  };
}

function companyJson(company: CompanyDoc & { _id?: unknown }, id: string): NonNullable<SessionView['company']> {
  return {
    id,
    legalName: company.legalName,
    tradingName: company.tradingName,
    slug: company.slug,
    currency: company.currency,
    timezone: company.timezone,
    status: company.status,
    settings: company.settings,
    modules: company.modules ?? {}
  };
}

async function companyView(companyId: string): Promise<SessionView['company']> {
  const company = await Company.findById(companyId);
  return company ? companyJson(company, String(company._id)) : null;
}

export interface LoginInput {
  email?: string;
  identifier?: string;
  portal?: 'platform' | 'company';
  companySlug?: string;
  password: string;
  userAgent?: string;
  ip?: string;
}

function loginIdentifier(input: LoginInput): { kind: 'email' | 'phone'; value: string } {
  const raw = (input.email ?? input.identifier ?? '').trim();
  if (input.email || raw.includes('@')) {
    return { kind: 'email', value: normalizeEmail(input.email ?? raw) };
  }
  return { kind: 'phone', value: normalizePhone(raw) };
}

async function findLoginUser(input: LoginInput) {
  const identity = loginIdentifier(input);
  if (identity.kind === 'email') {
    return User.findOne({ $or: [{ emailNormalized: identity.value }, { email: identity.value }] });
  }
  const matches = await User.find({
    realm: 'company',
    phoneNormalized: identity.value,
    status: UserStatus.Active
  }).limit(2);
  if (matches.length !== 1) return null;
  return matches[0] ?? null;
}

export async function login(input: LoginInput, kind: 'browser' | 'access'): Promise<{ token: string; view: SessionView }> {
  const identity = loginIdentifier(input);
  rateLimit(`login:${input.ip ?? 'unknown'}:${identity.value}`);
  const user = await findLoginUser(input);
  const hash = user?.passwordHash || (await dummyPasswordHash());
  const match = await verifyPassword(hash, input.password);
  if (!user || !user.passwordHash || !match || user.status !== UserStatus.Active) {
    throw new AppError('UNAUTHENTICATED', INVALID);
  }

  if (user.realm === 'company') {
    const company = await Company.findById(user.companyId);
    if (!company || company.status !== CompanyStatus.Active) {
      throw new AppError('COMPANY_SUSPENDED', 'This company cannot be accessed');
    }
  }

  const token = newSecret();
  const company = user.companyId ? await Company.findById(user.companyId) : null;
  const ttlMs = kind === 'access' ? config.accessTokenTtlMinutes * 60 * 1000 : config.sessionTtlHours * 60 * 60 * 1000;
  await Session.create({
    tokenHash: hashSecret(token),
    kind,
    userId: user._id,
    companyId: user.companyId,
    sessionGeneration: company?.sessionGeneration ?? 0,
    userAgent: input.userAgent ?? null,
    lastSeenAt: new Date(),
    pendingChallenge: null,
    expiresAt: new Date(Date.now() + ttlMs),
    revokedAt: null
  });
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });

  const view = await (user.realm === 'company' && user.companyId
    ? runWithTenant(
        { companyId: user.companyId, actor: { type: 'user', id: String(user._id), label: user.email || user.name } },
        () => sessionView(user)
      )
    : sessionView(user));
  return { token, view };
}

export async function logout(principal: Principal): Promise<void> {
  await Session.updateOne({ _id: principal.sessionId }, { $set: { revokedAt: new Date() } });
}

export async function me(principal: Principal): Promise<SessionView> {
  const user = await User.findById(principal.userId);
  if (!user) throw AppError.unauthenticated();
  const support = principal.supportAccessId
    ? {
        id: principal.supportAccessId,
        companyId: String(principal.companyId),
        expiresAt: (await SupportAccess.findById(principal.supportAccessId))?.expiresAt?.toISOString() ?? '',
        readOnly: true as const
      }
    : null;
  return sessionView(user, support);
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export async function issueTokenPair(input: LoginInput & { deviceId: string }): Promise<TokenPair> {
  const { token, view } = await login(input, 'access');
  const session = await Session.findOne({ tokenHash: hashSecret(token) });
  const refresh = newSecret();
  await RefreshToken.create({
    tokenHash: hashSecret(refresh),
    userId: view.user.id,
    companyId: view.user.companyId,
    deviceId: input.deviceId,
    familyId: newSecret(),
    accessSessionId: session?._id ?? null,
    expiresAt: new Date(Date.now() + config.refreshTokenTtlDays * 24 * 60 * 60 * 1000),
    revokedAt: null
  });
  return { accessToken: token, refreshToken: refresh, expiresIn: config.accessTokenTtlMinutes * 60 };
}

export async function rotateRefreshToken(refreshToken: string, deviceId: string): Promise<TokenPair> {
  const existing = await RefreshToken.findOne({ tokenHash: hashSecret(refreshToken) });
  if (!existing) throw new AppError('UNAUTHENTICATED', INVALID);
  if (existing.revokedAt || existing.replacedById || existing.expiresAt.getTime() <= Date.now()) {
    await RefreshToken.updateMany({ familyId: existing.familyId }, { $set: { revokedAt: new Date() } });
    if (existing.accessSessionId) {
      await Session.updateMany({ userId: existing.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    }
    throw new AppError('UNAUTHENTICATED', INVALID);
  }
  if (existing.deviceId !== deviceId) throw new AppError('UNAUTHENTICATED', INVALID);

  const user = await User.findById(existing.userId);
  if (!user || user.status !== UserStatus.Active || !user.passwordHash) throw new AppError('UNAUTHENTICATED', INVALID);

  const access = newSecret();
  const refresh = newSecret();
  const company = user.companyId ? await Company.findById(user.companyId) : null;
  if (user.realm === 'company' && (!company || company.status !== CompanyStatus.Active)) {
    throw new AppError('COMPANY_SUSPENDED', 'This company cannot be accessed');
  }
  const accessDoc = await Session.create({
    tokenHash: hashSecret(access),
    kind: 'access',
    userId: user._id,
    companyId: user.companyId,
    sessionGeneration: company?.sessionGeneration ?? 0,
    userAgent: null,
    lastSeenAt: new Date(),
    pendingChallenge: null,
    expiresAt: new Date(Date.now() + config.accessTokenTtlMinutes * 60 * 1000),
    revokedAt: null
  });
  const created = await RefreshToken.create({
    tokenHash: hashSecret(refresh),
    userId: user._id,
    companyId: user.companyId,
    deviceId,
    familyId: existing.familyId,
    accessSessionId: accessDoc._id,
    expiresAt: new Date(Date.now() + config.refreshTokenTtlDays * 24 * 60 * 60 * 1000),
    revokedAt: null
  });
  await RefreshToken.updateOne({ _id: existing._id }, { $set: { revokedAt: new Date(), replacedById: created._id } });
  if (existing.accessSessionId) {
    await Session.updateOne({ _id: existing.accessSessionId }, { $set: { revokedAt: new Date() } });
  }
  return { accessToken: access, refreshToken: refresh, expiresIn: config.accessTokenTtlMinutes * 60 };
}

export async function requestPasswordReset(input: { email?: string; identifier?: string; portal?: 'platform' | 'company'; companySlug?: string; ip?: string }): Promise<{ devToken?: string }> {
  const identity = loginIdentifier({ ...input, password: '' });
  rateLimit(`reset:${input.ip ?? 'unknown'}:${identity.value}`);
  const user = await findLoginUser({ ...input, password: '' });
  if (!user || user.status !== UserStatus.Active || !user.email) return {};
  const token = newSecret();
  user.passwordReset = { tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + RESET_TTL_MS) };
  await user.save();
  await queueEmail(undefined, {
    to: user.email,
    subject: 'Reset your password',
    text: `Reset your password: ${config.webOrigin}/reset-password?token=${token}`,
    companyId: user.companyId,
    dedupKey: `password-reset:${String(user._id)}:${user.passwordReset.tokenHash}`
  });
  return { devToken: devOnly(token) };
}

export async function resetPassword(token: string, password: string): Promise<void> {
  assertPasswordPolicy(password);
  const user = await User.findOne({ 'passwordReset.tokenHash': hashSecret(token) });
  if (!user || !user.passwordReset || user.passwordReset.expiresAt.getTime() <= Date.now()) {
    throw new AppError('UNAUTHENTICATED', 'This reset link is invalid or has expired');
  }
  assertPasswordPolicy(password, user.email ?? undefined);
  user.passwordHash = await hashPassword(password);
  user.passwordReset = null;
  await user.save();
  await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

export async function acceptInvitation(token: string, name: string, password: string): Promise<void> {
  const raw = await Invitation.collection.findOne({ tokenHash: hashSecret(token) });
  if (!raw || raw.acceptedAt || new Date(raw.expiresAt).getTime() <= Date.now()) {
    throw new AppError('UNAUTHENTICATED', 'This invitation is invalid or has expired');
  }
  const user = await User.findById(raw.userId);
  if (!user || user.status === UserStatus.Deactivated) {
    throw new AppError('UNAUTHENTICATED', 'This invitation is invalid or has expired');
  }
  assertPasswordPolicy(password, user.email ?? undefined);
  const passwordHash = await hashPassword(password);
  await runWithTenant(
    {
      companyId: raw.companyId as Types.ObjectId,
      actor: { type: 'user', id: String(user._id), label: user.email || name }
    },
    () =>
      withTransaction(async session => {
        const updated = await User.updateOne(
          { _id: user._id, status: UserStatus.Invited },
          { $set: { name: name.trim(), passwordHash, status: UserStatus.Active } },
          { session }
        );
        if (updated.matchedCount !== 1) {
          throw new AppError('UNAUTHENTICATED', 'This invitation is invalid or has expired');
        }
        await Invitation.updateOne(
          { _id: raw._id },
          { $set: { acceptedAt: new Date() }, $unset: { expiresAt: '' } },
          { session }
        );
        await writeAudit(session, {
          action: 'invitation.accept',
          entityType: 'user',
          entityId: String(user._id)
        });
      })
  );
}

export async function changePassword(principal: Principal, current: string, next: string): Promise<void> {
  const user = await User.findById(principal.userId);
  if (!user?.passwordHash) throw AppError.unauthenticated();
  const match = await verifyPassword(user.passwordHash, current);
  if (!match) throw new AppError('UNAUTHENTICATED', INVALID);
  assertPasswordPolicy(next, user.email ?? undefined);
  user.passwordHash = await hashPassword(next);
  await user.save();
  await Session.updateMany(
    { userId: user._id, _id: { $ne: principal.sessionId }, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
}
