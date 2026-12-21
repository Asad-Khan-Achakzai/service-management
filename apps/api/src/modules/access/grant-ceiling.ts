import {
  isKnownPermission,
  isOwnerOnlyPermission,
  isPlatformPermission,
  type PermissionKey
} from '@vsp/shared';
import { AppError } from '../../core/errors';

/**
 * Grant ceiling (plan section 8). Every rule throws a stable error code.
 * The owner role bypasses the assignable list, the subset rule and the rank rule
 * because it already holds every company key and outranks every other role.
 * It does not bypass the self rule.
 */

export interface CeilingActor {
  userId: string;
  roleId: string | null;
  permissions: ReadonlySet<string>;
  rank: number;
  assignableRoleIds: readonly string[];
  isOwner: boolean;
}

export interface CeilingRole {
  id: string;
  permissionKeys: readonly string[];
  rank: number;
  isOwnerRole: boolean;
  isRetired?: boolean;
}

export type CeilingAction = 'assign' | 'create-account' | 'manage-account' | 'edit-role';

export function assertRoleKeysAllowed(keys: readonly string[], isOwnerRole: boolean): void {
  for (const key of keys) {
    if (!isKnownPermission(key)) {
      throw new AppError('VALIDATION', `Unknown permission: ${key}`);
    }
    if (isPlatformPermission(key)) {
      throw new AppError('PLATFORM_PERMISSION_IN_COMPANY_ROLE', 'A company role cannot hold a platform permission');
    }
    if (!isOwnerRole && isOwnerOnlyPermission(key)) {
      throw new AppError('OWNER_ONLY_PERMISSION', 'This permission can only be held by the Company Admin role');
    }
  }
}

export function assertGrant(actor: CeilingActor, role: CeilingRole, action: CeilingAction, targetUserId?: string): void {
  assertRoleKeysAllowed(role.permissionKeys, role.isOwnerRole);

  if (targetUserId && targetUserId === actor.userId && (action === 'manage-account' || action === 'assign' || action === 'create-account')) {
    throw new AppError('SELF_MODIFICATION', 'You cannot change your own role or status');
  }

  if (action === 'edit-role' && actor.roleId && role.id === actor.roleId) {
    throw new AppError('SELF_MODIFICATION', 'You cannot edit the role you currently hold');
  }

  if (role.isRetired) {
    throw new AppError('ROLE_NOT_ASSIGNABLE', 'This role has been retired');
  }

  if (role.isOwnerRole && !actor.isOwner) {
    throw new AppError('ROLE_NOT_ASSIGNABLE', 'Only a Company Admin can assign the Company Admin role');
  }

  if (!actor.isOwner && (action === 'assign' || action === 'create-account')) {
    if (!actor.assignableRoleIds.includes(role.id)) {
      throw new AppError('ROLE_NOT_ASSIGNABLE', 'This role is not in your assignable list');
    }
  }

  // Subset rule applies when keys are being granted (assign, create, edit), not when
  // an account is only suspended or edited. A manager may suspend a lower role whose
  // keys they do not hold; they still cannot hand those keys on.
  if (!actor.isOwner && action !== 'manage-account') {
    for (const key of role.permissionKeys) {
      if (!actor.permissions.has(key)) {
        throw new AppError('GRANT_CEILING_EXCEEDED', 'You cannot grant a permission you do not hold');
      }
    }
  }

  if (actor.isOwner) return;

  if (action === 'create-account') {
    if (role.rank > actor.rank) {
      throw new AppError('RANK_NOT_PERMITTED', 'You cannot create an account above your rank');
    }
    if (role.rank === actor.rank && !actor.permissions.has('managers.create')) {
      throw new AppError('RANK_NOT_PERMITTED', 'Creating an account at your own rank requires managers.create');
    }
    return;
  }

  if (role.rank >= actor.rank) {
    throw new AppError('RANK_NOT_PERMITTED', 'You can only manage accounts and roles of a lower rank');
  }
}

export function actorHas(actor: CeilingActor, key: PermissionKey): boolean {
  return actor.isOwner || actor.permissions.has(key);
}
