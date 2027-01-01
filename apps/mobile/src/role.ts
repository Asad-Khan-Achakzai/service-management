import type { Workspace } from './types';

export type IdentityKind = 'owner' | 'manager' | 'driver' | 'none';

export function isOwnerIdentity(workspace: Workspace | null | undefined): boolean {
  return workspace?.isOwnerRole === true;
}

export function isDriverIdentity(workspace: Workspace | null | undefined): boolean {
  return Boolean(workspace?.hasDriverProfile);
}

export function identityKind(workspace: Workspace | null | undefined): IdentityKind {
  if (!workspace) return 'none';
  if (isOwnerIdentity(workspace)) return 'owner';
  if (workspace.surfaces.includes('operations')) return 'manager';
  if (isDriverIdentity(workspace)) return 'driver';
  return 'none';
}

export function identityLabel(workspace: Workspace | null | undefined): string {
  const kind = identityKind(workspace);
  if (kind === 'owner') return 'Owner';
  if (kind === 'manager') return workspace?.roleName?.trim() || 'Manager';
  if (kind === 'driver') return 'Driver';
  return 'Signed in';
}

export function hasPermission(workspace: Workspace | null | undefined, key: string): boolean {
  return Boolean(workspace?.permissions?.includes(key));
}
