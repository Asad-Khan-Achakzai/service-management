import { Types, type HydratedDocument, type ClientSession } from 'mongoose';
import { ApprovalStatus, UserStatus, isSensitivePermission } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { config } from '../../config/env';
import { devOnly } from '../../core/auth/http';
import { hashPassword, hashSecret, newSecret } from './crypto';
import { assertGrant, assertRoleKeysAllowed, type CeilingActor, type CeilingRole } from './grant-ceiling';
import { ApprovalRequest, Company, Invitation, Role, Session, User, type RoleDoc, type UserDoc } from './models';
import { notifyOwners, queueEmail } from './notifications';
import { notifyAccountSecurity } from '../notifications/business-events';
import { publishNotification } from '../notifications/publish';
import { normalizePhone } from './phone';
import { publicUser } from './auth.service';
import { Employee } from '../ops/models';
import { MANAGER_RANK } from './role-templates';
import {
  assertEmailAvailable,
  assertIdentityWritesOpen,
  claimActiveEmail,
  identityEmail
} from './email-identity';
import type { Principal, PublicUser } from './principal';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CEILING_CODES = new Set([
  'ROLE_NOT_ASSIGNABLE',
  'GRANT_CEILING_EXCEEDED',
  'RANK_NOT_PERMITTED',
  'SELF_MODIFICATION',
  'OWNER_ONLY_PERMISSION',
  'PLATFORM_PERMISSION_IN_COMPANY_ROLE'
]);

export function actorFrom(principal: Principal): CeilingActor {
  return {
    userId: principal.userId,
    roleId: principal.roleId,
    permissions: principal.permissions,
    rank: principal.rank,
    assignableRoleIds: principal.assignableRoleIds,
    isOwner: principal.isOwner
  };
}

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}

function oid(id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound();
  return new Types.ObjectId(id);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function auditRefusal(actor: CeilingActor, err: unknown): Promise<void> {
  if (!(err instanceof AppError) || !CEILING_CODES.has(err.code)) return;
  await withTransaction(async session => {
    await writeAudit(session, {
      action: 'access.escalation_refused',
      entityType: 'user',
      entityId: actor.userId,
      after: { code: err.code, message: err.message }
    });
  });
}

async function guard<T>(actor: CeilingActor, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    await auditRefusal(actor, err);
    throw err;
  }
}

function asCeiling(role: RoleDoc & { _id: unknown }): CeilingRole {
  return {
    id: String(role._id),
    permissionKeys: role.permissionKeys,
    rank: role.rank,
    isOwnerRole: role.isOwnerRole,
    isRetired: role.isRetired
  };
}

async function loadRole(id: string): Promise<HydratedDocument<RoleDoc>> {
  const role = await Role.findOne({ _id: oid(id), companyId: companyId() });
  if (!role) throw AppError.notFound();
  return role;
}

async function loadCompanyUser(id: string): Promise<HydratedDocument<UserDoc>> {
  const user = await User.findOne({ _id: oid(id), realm: 'company', companyId: companyId() });
  if (!user) throw AppError.notFound();
  return user;
}

async function assertAnotherActiveOwner(
  user: { _id: unknown; status: string; roleId?: Types.ObjectId | null },
  role: { _id: unknown; isOwnerRole: boolean } | null,
  remainsOwner: boolean
): Promise<void> {
  if (!role?.isOwnerRole || user.status !== UserStatus.Active || remainsOwner) return;
  const others = await User.countDocuments({
    companyId: companyId(),
    roleId: role._id,
    status: UserStatus.Active,
    _id: { $ne: user._id }
  });
  if (others < 1) throw new AppError('LAST_OWNER', 'A company must keep one active Company Admin');
}

async function assertNotLastOwner(
  user: UserDoc & { _id: unknown },
  session: ClientSession,
  nextActiveOwner: boolean
): Promise<void> {
  const role = user.roleId ? await Role.findOne({ _id: user.roleId }).session(session) : null;
  if (!role?.isOwnerRole || user.status !== UserStatus.Active || nextActiveOwner) return;
  const others = await User.countDocuments({
    companyId: companyId(),
    roleId: role._id,
    status: UserStatus.Active,
    _id: { $ne: user._id }
  }).session(session);
  if (others < 1) throw new AppError('LAST_OWNER', 'A company must keep one active Company Admin');
}

export interface AccountInput {
  name: string;
  email?: string;
  phone?: string;
  roleId: string;
  password?: string;
  passwordHash?: string | null;
}

export interface AccountResult {
  user: PublicUser | null;
  approval: { id: string; status: string } | null;
  devToken?: string;
}

export async function createAccount(actor: CeilingActor, input: AccountInput): Promise<AccountResult> {
  return guard(actor, async () => {
    assertIdentityWritesOpen();
    const role = await loadRole(input.roleId);
    const ceiling = asCeiling(role);
    assertGrant(actor, ceiling, 'create-account');
    if (input.email) {
      const identity = identityEmail(input.email);
      if (identity) await assertEmailAvailable(identity.emailNormalized);
    }

    if (!actor.isOwner && role.rank < actor.rank && !actor.permissions.has('users.invite')) {
      throw AppError.forbidden();
    }

    if (!actor.isOwner && role.rank === actor.rank) {
      const company = await Company.findById(companyId());
      const mode = company?.settings.managerCreation ?? 'not_allowed';
      if (mode === 'not_allowed') {
        throw new AppError('BUSINESS_RULE', 'Creating an account at your own rank is turned off for this company');
      }
      if (mode === 'owner_approval') {
        return withTransaction(async session => {
          const created = await ApprovalRequest.create(
            [
              {
                type: 'manager_creation',
                permissionKey: 'owners.manage',
                requestedBy: actor.userId,
                payload: {
                  name: input.name.trim(),
                  email: input.email ? identityEmail(input.email)?.email ?? null : null,
                  phone: input.phone ?? null,
                  roleId: String(role._id)
                },
                status: ApprovalStatus.Pending
              }
            ] as any,
            { session }
          );
          const approval = created[0] as { _id: unknown; status: string };
          await writeAudit(session, {
            action: 'approval.requested',
            entityType: 'approval_request',
            entityId: String(approval._id),
            after: { type: 'manager_creation', roleId: String(role._id) }
          });
          await notifyOwners(session, companyId(), {
            type: 'approval.requested',
            title: 'Manager account awaiting approval',
            body: `${input.name} was submitted for the ${role.name} role.`,
            dedupKey: `approval:${String(approval._id)}:requested`,
            actorId: actor.userId,
            subjectKey: `approval:${String(approval._id)}`,
            destination: { kind: 'admin_approvals' }
          });
          return { user: null, approval: { id: String(approval._id), status: approval.status } };
        });
      }
    }

    return withTransaction(session => provision(actor, input, role, session));
  });
}

/** Create a company account inside an existing transaction. Used by driver creation. */
export async function provisionAccountInSession(
  actor: CeilingActor,
  input: AccountInput,
  session: ClientSession
): Promise<AccountResult> {
  return guard(actor, async () => {
    assertIdentityWritesOpen();
    const role = await loadRole(input.roleId);
    const ceiling = asCeiling(role);
    assertGrant(actor, ceiling, 'create-account');
    if (input.email) {
      const identity = identityEmail(input.email);
      if (identity) await assertEmailAvailable(identity.emailNormalized);
    }
    if (!actor.isOwner && role.rank < actor.rank && !actor.permissions.has('users.invite')) {
      throw AppError.forbidden();
    }
    return provision(actor, input, role, session);
  });
}

async function provision(
  actor: CeilingActor,
  input: AccountInput,
  role: RoleDoc & { _id: Types.ObjectId },
  session: ClientSession
): Promise<AccountResult> {
  const identity = input.email ? identityEmail(input.email) : null;
  const email = identity?.email ?? null;
  const emailNormalized = identity?.emailNormalized ?? null;
  const phone = input.phone?.trim() || null;
  const phoneNormalized = phone ? normalizePhone(phone) : null;
  if (!email && !phoneNormalized) throw new AppError('VALIDATION', 'An email or phone number is required');
  if (emailNormalized) await assertEmailAvailable(emailNormalized);
  if (input.password) {
    const { assertPasswordPolicy } = await import('./crypto');
    assertPasswordPolicy(input.password, email ?? phoneNormalized ?? undefined);
  }

  const token = input.password || input.passwordHash ? null : newSecret();
  const passwordHash = input.passwordHash ?? (input.password ? await hashPassword(input.password) : null);
  const status = passwordHash ? UserStatus.Active : UserStatus.Invited;

  try {
    const created = await User.create(
        [
          {
            realm: 'company',
            companyId: companyId(),
            name: input.name.trim(),
            email,
            emailNormalized,
            phone,
            phoneNormalized,
            passwordHash,
            roleId: role._id,
            permissionKeys: [],
            status,
            invitedBy: actor.userId
          }
        ] as any,
        { session }
      );
      const user = created[0] as UserDoc & { _id: Types.ObjectId };
      if (emailNormalized) await claimActiveEmail(user._id, emailNormalized, session);
      if (token) {
        await Invitation.create(
          [
            {
              userId: user._id,
              email,
              phone,
              roleId: role._id,
              invitedBy: actor.userId,
              tokenHash: hashSecret(token),
              expiresAt: new Date(Date.now() + INVITE_TTL_MS),
              acceptedAt: null
            }
          ] as any,
          { session }
        );
        if (email) {
          await queueEmail(session, {
            to: email,
            subject: 'You have been invited',
            text: `Accept your invitation: ${config.webOrigin}/accept-invitation?token=${token}`,
            companyId: companyId(),
            dedupKey: `invite:${String(user._id)}`
          });
        }
      }
      await writeAudit(session, {
        action: 'user.create',
        entityType: 'user',
        entityId: String(user._id),
        after: { roleId: String(role._id), status, email }
      });
      if (role.rank >= MANAGER_RANK) {
        await notifyOwners(session, companyId(), {
          type: 'access.manager_created',
          title: 'Manager-rank account created',
          body: `${user.name} was added to the ${role.name} role.`,
          dedupKey: `user:${String(user._id)}:manager_created`,
          actorId: actor.userId,
          destination: { kind: 'admin_users' }
        });
      }
      return {
        user: publicUser(user),
        approval: null,
        devToken: token ? devOnly(token) : undefined
      };
  } catch (err) {
    if (isDuplicateKeyError(err) || (err instanceof AppError && err.code === 'DUPLICATE')) {
      const message = err instanceof AppError && err.message.includes('email') && !err.message.includes('phone')
        ? 'A user with this email already exists'
        : err instanceof AppError && err.message.includes('phone') && !err.message.includes('email')
          ? 'A user with this phone already exists'
          : 'A user with this email or phone already exists';
      throw new AppError('DUPLICATE', message);
    }
    throw err;
  }
}

export async function listUsers(query: { page: number; limit: number; q?: string; status?: string }): Promise<{ rows: PublicUser[]; total: number }> {
  const filter: Record<string, unknown> = { realm: 'company', companyId: companyId() };
  if (query.status) filter.status = query.status;
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }];
  }
  const [rows, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    User.countDocuments(filter)
  ]);
  return { rows: await withEmployeePhotos(rows.map(row => publicUser(row)), rows), total };
}

async function withEmployeePhotos(users: PublicUser[], source: Array<{ employeeId?: unknown }>): Promise<PublicUser[]> {
  const employeeIds = source.map(row => row.employeeId).filter(Boolean);
  const employees = employeeIds.length ? await Employee.find({ _id: { $in: employeeIds } }).select('photoAttachmentId') : [];
  const photos = new Map(employees.map(employee => [String(employee._id), employee.photoAttachmentId ? String(employee.photoAttachmentId) : null]));
  return users.map((user, index) => {
    const employeeId = source[index]?.employeeId ? String(source[index].employeeId) : null;
    return { ...user, employeeId, photoAttachmentId: employeeId ? photos.get(employeeId) ?? null : null };
  });
}

export async function getUser(id: string): Promise<PublicUser> {
  const user = await loadCompanyUser(id);
  const enriched = await withEmployeePhotos([publicUser(user)], [user]);
  if (!enriched[0]) throw AppError.notFound();
  return enriched[0];
}

export async function updateUser(actor: CeilingActor, id: string, patch: { name?: string; email?: string; phone?: string | null }): Promise<PublicUser> {
  return guard(actor, async () => {
    if (patch.email !== undefined) {
      throw new AppError('VALIDATION', 'Email changes require the verified email-change flow');
    }
    const user = await loadCompanyUser(id);
    if (actor.userId !== String(user._id)) {
      const role = user.roleId ? await loadRole(String(user.roleId)) : null;
      if (role) assertGrant(actor, asCeiling(role), 'manage-account', String(user._id));
    }
    const nextPhone = patch.phone !== undefined ? (patch.phone || null) : user.phone ?? null;
    const nextPhoneNormalized = nextPhone ? normalizePhone(nextPhone) : null;
    if (patch.phone !== undefined || patch.name) {
      const { assertDriverPhoneAvailable } = await import('../ops/driver-identity');
      if (patch.phone !== undefined) {
        await assertDriverPhoneAvailable(nextPhoneNormalized, {
          userId: String(user._id),
          employeeId: user.employeeId ? String(user.employeeId) : null
        });
      }
    }
    try {
      await withTransaction(async session => {
        if (patch.phone !== undefined) {
          user.phone = nextPhone;
          user.phoneNormalized = nextPhoneNormalized;
        }
        if (patch.name) user.name = patch.name.trim();
        await user.save({ session });
        if (user.employeeId && (patch.phone !== undefined || patch.name)) {
          const employeeSet: Record<string, unknown> = {};
          if (patch.phone !== undefined) {
            employeeSet.phone = nextPhone;
            employeeSet.phoneNormalized = nextPhoneNormalized;
          }
          if (patch.name) employeeSet.name = patch.name.trim();
          await Employee.updateOne({ _id: user.employeeId }, { $set: employeeSet }, { session });
        }
        await writeAudit(session, { action: 'user.update', entityType: 'user', entityId: String(user._id), after: patch });
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A user with this phone already exists');
      throw err;
    }
    return publicUser(user);
  });
}

export async function setUserStatus(actor: CeilingActor, id: string, status: string): Promise<PublicUser> {
  return guard(actor, async () => {
    const user = await loadCompanyUser(id);
    const role = user.roleId ? await loadRole(String(user.roleId)) : null;
    const removesLastOwner = Boolean(role?.isOwnerRole && user.status === UserStatus.Active && status !== UserStatus.Active);
    const isSelf = actor.userId === String(user._id);
    if (removesLastOwner && isSelf) await assertAnotherActiveOwner(user, role, false);
    if (role) assertGrant(actor, asCeiling(role), 'manage-account', String(user._id));
    else if (isSelf) throw new AppError('SELF_MODIFICATION', 'You cannot change your own status');
    if (removesLastOwner && !isSelf) await assertAnotherActiveOwner(user, role, false);
    await withTransaction(async session => {
      await assertNotLastOwner(user, session, status === UserStatus.Active && !!role?.isOwnerRole);
      user.status = status;
      await user.save({ session });
      if (status !== UserStatus.Active) {
        await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } }, { session });
        const { revokeRefreshTokens } = await import('./session-revoke');
        await revokeRefreshTokens({ userId: user._id }, session);
        const { withdrawOffersForEmployee } = await import('../ops/services');
        await withdrawOffersForEmployee(session, user.employeeId);
      }
      await writeAudit(session, {
        action: 'user.status',
        entityType: 'user',
        entityId: String(user._id),
        after: { status }
      });
    });
    return publicUser(user);
  });
}

export async function setUserRole(actor: CeilingActor, id: string, roleId: string): Promise<PublicUser> {
  return guard(actor, async () => {
    const user = await loadCompanyUser(id);
    const current = user.roleId ? await loadRole(String(user.roleId)) : null;
    const next = await loadRole(roleId);
    const removesLastOwner = Boolean(current?.isOwnerRole && user.status === UserStatus.Active && !next.isOwnerRole);
    const isSelf = actor.userId === String(user._id);
    if (removesLastOwner && isSelf) await assertAnotherActiveOwner(user, current, false);
    if (current) assertGrant(actor, asCeiling(current), 'manage-account', String(user._id));
    assertGrant(actor, asCeiling(next), 'assign', String(user._id));
    if (removesLastOwner && !isSelf) await assertAnotherActiveOwner(user, current, false);
    await withTransaction(async session => {
      await assertNotLastOwner(user, session, next.isOwnerRole && user.status === UserStatus.Active);
      const before = user.roleId ? String(user.roleId) : null;
      user.roleId = next._id;
      await user.save({ session });
      await writeAudit(session, {
        action: 'user.role',
        entityType: 'user',
        entityId: String(user._id),
        before: { roleId: before },
        after: { roleId: String(next._id) }
      });
      await notifyAccountSecurity(session, {
        userId: String(user._id),
        actorId: actor.userId,
        title: 'Role changed',
        body: `${user.name} is now in the ${next.name} role.`,
        dedupKey: `user:${String(user._id)}:role:${String(next._id)}`
      });
    });
    return publicUser(user);
  });
}

export async function setUserPassword(actor: CeilingActor, id: string, password: string): Promise<void> {
  return guard(actor, async () => {
    const user = await loadCompanyUser(id);
    const role = user.roleId ? await loadRole(String(user.roleId)) : null;
    if (role) assertGrant(actor, asCeiling(role), 'manage-account', String(user._id));
    const { assertPasswordPolicy } = await import('./crypto');
    assertPasswordPolicy(password, user.email ?? undefined);
    user.passwordHash = await hashPassword(password);
    await withTransaction(async session => {
      await user.save({ session });
      await writeAudit(session, { action: 'user.password_reset', entityType: 'user', entityId: String(user._id) });
      await notifyAccountSecurity(session, {
        userId: String(user._id),
        actorId: actor.userId,
        title: 'Password changed',
        body: `The password for ${user.name} was changed.`,
        dedupKey: `user:${String(user._id)}:password:${Date.now()}`
      });
    });
    await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    const { revokeRefreshTokens } = await import('./session-revoke');
    await revokeRefreshTokens({ userId: user._id });
  });
}

export async function listRoles(): Promise<unknown[]> {
  const roles = await Role.find({ companyId: companyId() }).sort({ rank: -1, name: 1 });
  return roles.map(roleJson);
}

export async function listAssignable(actor: CeilingActor): Promise<unknown[]> {
  const role = actor.roleId ? await Role.findOne({ _id: actor.roleId, companyId: companyId() }) : null;
  const ids = role?.assignableRoleIds ?? [];
  const roles = await Role.find({ companyId: companyId(), _id: { $in: ids }, isRetired: { $ne: true } }).sort({ rank: -1 });
  return roles.map(roleJson);
}

export async function createRole(actor: CeilingActor, input: { name: string; permissionKeys: string[]; rank?: number }): Promise<unknown> {
  return guard(actor, async () => {
    assertRoleKeysAllowed(input.permissionKeys, false);
    const rank = input.rank ?? Math.max(1, actor.rank - 1);
    const draft: CeilingRole = { id: 'new', permissionKeys: input.permissionKeys, rank, isOwnerRole: false, isRetired: false };
    assertGrant(actor, draft, 'edit-role');
    if (!actor.isOwner && rank >= actor.rank) {
      throw new AppError('RANK_NOT_PERMITTED', 'A new role must rank below you');
    }
    try {
      return await withTransaction(async session => {
        const created = await Role.create(
          [
            {
              name: input.name.trim(),
              permissionKeys: input.permissionKeys,
              rank,
              assignableRoleIds: [],
              isOwnerRole: false,
              isSystemTemplate: false,
              isRetired: false
            }
          ] as any,
          { session }
        );
        const role = created[0] as RoleDoc & { _id: Types.ObjectId };
        await Role.updateOne({ isOwnerRole: true }, { $addToSet: { assignableRoleIds: role._id } }, { session });
        await writeAudit(session, {
          action: 'role.create',
          entityType: 'role',
          entityId: String(role._id),
          after: { permissionKeys: input.permissionKeys, rank }
        });
        await notifySensitive(session, [], input.permissionKeys, role.name);
        return roleJson(role);
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A role with this name already exists');
      throw err;
    }
  });
}

export async function updateRole(actor: CeilingActor, id: string, input: { name?: string; permissionKeys?: string[] }): Promise<unknown> {
  return guard(actor, async () => {
    const role = await loadRole(id);
    if (role.isRetired) throw new AppError('BUSINESS_RULE', 'A retired role cannot be edited');
    if (role.isOwnerRole) throw new AppError('BUSINESS_RULE', 'The Company Admin role cannot be edited');
    const nextKeys = input.permissionKeys ?? role.permissionKeys;
    assertRoleKeysAllowed(nextKeys, false);
    assertGrant(actor, { id: String(role._id), permissionKeys: nextKeys, rank: role.rank, isOwnerRole: false, isRetired: false }, 'edit-role');
    const before = [...role.permissionKeys];
    if (input.name) role.name = input.name.trim();
    role.permissionKeys = [...nextKeys];
    if (nextKeys.includes('managers.create') && !before.includes('managers.create')) {
      const manager = await Role.findOne({ companyId: companyId(), name: 'Manager', isSystemTemplate: true });
      const addId = manager?._id ?? role._id;
      if (!role.assignableRoleIds.some(item => String(item) === String(addId))) {
        role.assignableRoleIds.push(addId);
      }
    }
    try {
      await withTransaction(async session => {
        await role.save({ session });
        await writeAudit(session, {
          action: 'role.update',
          entityType: 'role',
          entityId: String(role._id),
          before: { permissionKeys: before },
          after: { permissionKeys: role.permissionKeys, name: role.name }
        });
        await notifySensitive(session, before, role.permissionKeys, role.name);
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A role with this name already exists');
      throw err;
    }
    return roleJson(role);
  });
}

export async function updateDelegation(
  actor: CeilingActor,
  id: string,
  input: { rank: number; assignableRoleIds: string[] }
): Promise<unknown> {
  return guard(actor, async () => {
    const role = await loadRole(id);
    if (role.isRetired) throw new AppError('BUSINESS_RULE', 'A retired role cannot be edited');
    if (role.isOwnerRole && input.rank !== role.rank) {
      throw new AppError('BUSINESS_RULE', 'The Company Admin rank cannot be changed');
    }
    if (!role.isOwnerRole && input.rank >= 100) {
      throw new AppError('RANK_NOT_PERMITTED', 'Only the Company Admin role can hold rank 100');
    }
    const ids = input.assignableRoleIds.map(oid);
    const found = await Role.find({ companyId: companyId(), _id: { $in: ids } });
    if (found.length !== ids.length) throw AppError.notFound('One or more roles were not found');
    if (found.some(item => item.isRetired)) {
      throw new AppError('ROLE_NOT_ASSIGNABLE', 'A retired role cannot be placed in an assignable list');
    }
    if (!role.isOwnerRole && found.some(item => item.isOwnerRole)) {
      throw new AppError('ROLE_NOT_ASSIGNABLE', 'The Company Admin role cannot be placed in an assignable list');
    }
    const before = { rank: role.rank, assignableRoleIds: role.assignableRoleIds.map(String) };
    role.rank = input.rank;
    role.assignableRoleIds = ids;
    await withTransaction(async session => {
      await role.save({ session });
      await writeAudit(session, {
        action: 'role.delegation',
        entityType: 'role',
        entityId: String(role._id),
        before,
        after: { rank: role.rank, assignableRoleIds: ids.map(String) }
      });
    });
    return roleJson(role);
  });
}

async function notifySensitive(session: ClientSession, before: string[], after: string[], roleName: string): Promise<void> {
  const added = after.filter(key => !before.includes(key) && isSensitivePermission(key));
  if (added.length === 0) return;
  await notifyOwners(session, companyId(), {
    type: 'access.sensitive_grant',
    title: 'Sensitive permissions granted',
    body: `${roleName} gained: ${added.join(', ')}`,
    dedupKey: `role:${new Types.ObjectId().toHexString()}:sensitive_grant`,
    actorId: requireTenantContext().actor.id,
    destination: { kind: 'admin_roles' }
  });
}

export async function listApprovals(actor: CeilingActor, status?: string): Promise<unknown[]> {
  const filter: Record<string, unknown> = { companyId: companyId() };
  if (status) filter.status = status;
  if (!actor.isOwner) filter.requestedBy = actor.userId;
  const rows = await ApprovalRequest.find(filter).sort({ createdAt: -1 }).limit(100);
  return rows.map(row => ({
    id: String(row._id),
    type: row.type,
    status: row.status,
    payload: row.payload,
    requestedBy: String(row.requestedBy),
    decidedBy: row.decidedBy ? String(row.decidedBy) : null,
    decidedAt: row.decidedAt,
    note: row.note,
    createdAt: row.createdAt
  }));
}

export async function decideApproval(
  actor: CeilingActor,
  id: string,
  decision: 'approved' | 'rejected',
  note: string | undefined,
  session: ClientSession
): Promise<unknown> {
  if (!actor.isOwner) throw AppError.forbidden();
  const existing = await ApprovalRequest.findOne({ _id: oid(id) }).session(session);
  if (!existing) throw AppError.notFound();
  if (existing.status !== ApprovalStatus.Pending) {
    throw new AppError('ALREADY_DECIDED', 'This approval was already decided', {
      details: { status: existing.status, decidedAt: existing.decidedAt }
    });
  }
  const updated = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: ApprovalStatus.Pending },
    { $set: { status: decision === 'approved' ? ApprovalStatus.Approved : ApprovalStatus.Rejected, decidedBy: actor.userId, decidedAt: new Date(), note: note ?? null } },
    { session, new: true }
  );
  if (!updated) {
    throw new AppError('ALREADY_DECIDED', 'This approval was already decided');
  }
  let account: AccountResult | null = null;
  if (decision === 'approved' && updated.type === 'manager_creation') {
    const payload = updated.payload as { name: string; email?: string | null; phone?: string | null; roleId: string };
    const role = await loadRole(payload.roleId);
    account = await provision(
      actor,
      { name: payload.name, email: payload.email ?? undefined, phone: payload.phone ?? undefined, roleId: payload.roleId },
      role,
      session
    );
  }
  await writeAudit(session, {
    action: 'approval.decide',
    entityType: 'approval_request',
    entityId: String(updated._id),
    after: { decision, note: note ?? null }
  });
  await publishNotification(session, {
    type: 'approval.decided',
    dedupKey: `approval:${String(updated._id)}:decided`,
    userIds: [String(updated.requestedBy)],
    actorId: actor.userId,
    title: decision === 'approved' ? 'Approval granted' : 'Approval rejected',
    body: `Your request was ${decision}.`,
    destination: { kind: 'inbox' }
  });
  return { id: String(updated._id), status: updated.status, account };
}

function roleJson(role: RoleDoc & { _id: unknown }) {
  return {
    id: String(role._id),
    name: role.name,
    permissionKeys: role.permissionKeys,
    rank: role.rank,
    assignableRoleIds: role.assignableRoleIds.map(id => String(id)),
    isOwnerRole: role.isOwnerRole,
    isSystemTemplate: role.isSystemTemplate,
    isRetired: Boolean(role.isRetired)
  };
}

export async function addOwner(actor: CeilingActor, input: AccountInput): Promise<AccountResult> {
  const owner = await Role.findOne({ companyId: companyId(), isOwnerRole: true });
  if (!owner) throw AppError.notFound();
  return createAccount({ ...actor, isOwner: true }, { ...input, roleId: String(owner._id) });
}

export async function removeOwner(actor: CeilingActor, userId: string): Promise<PublicUser> {
  return setUserStatus(actor, userId, UserStatus.Deactivated);
}
