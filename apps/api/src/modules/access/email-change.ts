import { Types } from 'mongoose';
import { UserStatus } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { runWithTenant } from '../../core/db/tenant-context';
import { writeAudit } from '../../core/audit/audit';
import { config } from '../../config/env';
import { devOnly, rateLimit } from '../../core/auth/http';
import { hashSecret, newSecret, verifyPassword } from './crypto';
import {
  assertEmailAvailable,
  assertIdentityWritesOpen,
  claimPendingEmail,
  identityEmail,
  releasePendingEmail,
  swapEmailClaims
} from './email-identity';
import { Role, Session, User, type UserDoc } from './models';
import { queueEmail } from './notifications';
import type { Principal } from './principal';
import { actorFrom } from './directory';
import { assertGrant, type CeilingActor } from './grant-ceiling';

const EMAIL_CHANGE_TTL_MS = 60 * 60 * 1000;

async function loadTarget(principal: Principal, userId?: string): Promise<UserDoc & { _id: Types.ObjectId }> {
  const targetId = userId && userId !== principal.userId ? userId : principal.userId;
  const user = await User.findById(targetId);
  if (!user) throw AppError.notFound();

  if (String(user._id) === principal.userId) return user as UserDoc & { _id: Types.ObjectId };

  if (principal.realm !== 'company' || !principal.companyId || !principal.permissions.has('users.manage')) {
    throw AppError.forbidden();
  }
  if (user.realm !== 'company' || String(user.companyId) !== String(principal.companyId)) {
    throw AppError.notFound();
  }
  const actor: CeilingActor = actorFrom(principal);
  if (user.roleId) {
    const role = await Role.findOne({ _id: user.roleId, companyId: principal.companyId });
    if (role) {
      assertGrant(actor, {
        id: String(role._id),
        permissionKeys: role.permissionKeys,
        rank: role.rank,
        isOwnerRole: role.isOwnerRole,
        isRetired: role.isRetired
      }, 'manage-account', String(user._id));
    }
  }
  return user as UserDoc & { _id: Types.ObjectId };
}

export async function requestEmailChange(
  principal: Principal,
  input: { email: string; currentPassword: string; userId?: string; ip?: string }
): Promise<{ pendingEmail: string; devToken?: string }> {
  rateLimit(`email-change:${input.ip ?? 'unknown'}:${principal.userId}`);
  assertIdentityWritesOpen();
  const user = await loadTarget(principal, input.userId);
  if (user.status === UserStatus.Deactivated) throw AppError.forbidden();
  if (!user.passwordHash) throw new AppError('UNAUTHENTICATED', 'Invalid credentials');
  const match = await verifyPassword(user.passwordHash, input.currentPassword);
  if (!match) throw new AppError('UNAUTHENTICATED', 'Invalid credentials');

  const identity = identityEmail(input.email);
  if (!identity) throw new AppError('VALIDATION', 'A valid email address is required');
  if (user.emailNormalized === identity.emailNormalized || user.email === identity.email) {
    throw new AppError('VALIDATION', 'The new email must be different from the current address');
  }
  await assertEmailAvailable(identity.emailNormalized, String(user._id));

  const token = newSecret();
  const run = async () =>
    withTransaction(async session => {
      await claimPendingEmail(user._id, identity.emailNormalized, session);
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            pendingEmail: identity.email,
            pendingEmailNormalized: identity.emailNormalized,
            emailChange: {
              tokenHash: hashSecret(token),
              expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
              requestedBy: principal.userId
            }
          }
        },
        { session }
      );
      await writeAudit(session, {
        action: 'user.email_change_requested',
        entityType: 'user',
        entityId: String(user._id),
        before: { email: user.email ?? null },
        after: { pendingEmail: identity.email, requestedBy: principal.userId }
      });
      await queueEmail(session, {
        to: identity.email,
        subject: 'Confirm your new email',
        text: `Confirm your new email: ${config.webOrigin}/confirm-email-change?token=${token}`,
        companyId: user.companyId,
        dedupKey: `email-change:${String(user._id)}:${hashSecret(token)}`
      });
      if (user.email) {
        await queueEmail(session, {
          to: user.email,
          subject: 'Email change requested',
          text: 'A request was made to change the email on this account. If this was not you, contact your administrator.',
          companyId: user.companyId,
          dedupKey: `email-change-notice:${String(user._id)}:${hashSecret(token)}`
        });
      }
    });

  if (user.realm === 'company' && user.companyId) {
    await runWithTenant(
      { companyId: user.companyId, actor: { type: 'user', id: principal.userId, label: principal.label } },
      run
    );
  } else {
    await run();
  }

  return { pendingEmail: identity.email, devToken: devOnly(token) };
}

export async function confirmEmailChange(token: string, ip?: string): Promise<void> {
  rateLimit(`email-change-confirm:${ip ?? 'unknown'}`);
  const hashed = hashSecret(token);
  const user = await User.findOne({ 'emailChange.tokenHash': hashed });
  if (!user || !user.emailChange || user.emailChange.expiresAt.getTime() <= Date.now() || !user.pendingEmailNormalized) {
    throw new AppError('UNAUTHENTICATED', 'This email-change link is invalid or has expired');
  }

  const nextEmail = user.pendingEmail ?? user.pendingEmailNormalized;
  const nextNormalized = user.pendingEmailNormalized;
  const previous = user.emailNormalized ?? user.email ?? null;

  const apply = async () =>
    withTransaction(async session => {
      const current = await User.findOne({ _id: user._id, 'emailChange.tokenHash': hashed }).session(session);
      if (!current || !current.emailChange || current.emailChange.expiresAt.getTime() <= Date.now() || current.pendingEmailNormalized !== nextNormalized) {
        throw new AppError('UNAUTHENTICATED', 'This email-change link is invalid or has expired');
      }
      await swapEmailClaims(current._id, previous, nextNormalized, session);
      await User.updateOne(
        { _id: current._id },
        {
          $set: { email: nextEmail, emailNormalized: nextNormalized },
          $unset: { pendingEmail: 1, pendingEmailNormalized: 1, emailChange: 1 }
        },
        { session }
      );
      if (current.employeeId) {
        const { Employee } = await import('../ops/models');
        const { assertDriverEmailAvailable } = await import('../ops/driver-identity');
        await assertDriverEmailAvailable(nextNormalized, {
          employeeId: String(current.employeeId),
          userId: String(current._id)
        }, session);
        await Employee.updateOne({ _id: current.employeeId }, { $set: { email: nextNormalized } }, { session });
      }
      await Session.updateMany({ userId: current._id, revokedAt: null }, { $set: { revokedAt: new Date() } }, { session });
      const { revokeRefreshTokens } = await import('./session-revoke');
      await revokeRefreshTokens({ userId: current._id }, session);
      await writeAudit(session, {
        action: 'user.email_changed',
        entityType: 'user',
        entityId: String(current._id),
        before: { email: previous },
        after: { email: nextEmail }
      });
    });

  if (user.realm === 'company' && user.companyId) {
    await runWithTenant(
      { companyId: user.companyId, actor: { type: 'user', id: String(user._id), label: user.email || user.name } },
      apply
    );
  } else {
    await apply();
  }
}

export async function cancelEmailChange(principal: Principal, userId?: string): Promise<void> {
  assertIdentityWritesOpen();
  const user = await loadTarget(principal, userId);
  if (!user.pendingEmailNormalized) return;

  const apply = async () =>
    withTransaction(async session => {
      await releasePendingEmail(user._id, session);
      await User.updateOne(
        { _id: user._id },
        { $unset: { pendingEmail: 1, pendingEmailNormalized: 1, emailChange: 1 } },
        { session }
      );
      await writeAudit(session, {
        action: 'user.email_change_cancelled',
        entityType: 'user',
        entityId: String(user._id),
        before: { pendingEmail: user.pendingEmail ?? null },
        after: { pendingEmail: null }
      });
    });

  if (user.realm === 'company' && user.companyId) {
    await runWithTenant(
      { companyId: user.companyId, actor: { type: 'user', id: principal.userId, label: principal.label } },
      apply
    );
  } else {
    await apply();
  }
}
