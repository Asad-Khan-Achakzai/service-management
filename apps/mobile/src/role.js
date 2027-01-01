export function isOwnerIdentity(workspace) {
  return workspace?.isOwnerRole === true;
}

export function isDriverIdentity(workspace) {
  return Boolean(workspace?.hasDriverProfile);
}

export function identityKind(workspace) {
  if (!workspace) return 'none';
  if (isOwnerIdentity(workspace)) return 'owner';
  if ((workspace.surfaces || []).includes('operations')) return 'manager';
  if (isDriverIdentity(workspace)) return 'driver';
  return 'none';
}

export function identityLabel(workspace) {
  const kind = identityKind(workspace);
  if (kind === 'owner') return 'Owner';
  if (kind === 'manager') return (workspace?.roleName || '').trim() || 'Manager';
  if (kind === 'driver') return 'Driver';
  return 'Signed in';
}

export function hasPermission(workspace, key) {
  return Boolean(workspace?.permissions?.includes(key));
}
