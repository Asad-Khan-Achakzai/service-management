import type { ClientSession, Types } from 'mongoose';
import { UserStatus, type PermissionKey } from '@vsp/shared';
import { requireTenantContext } from '../../core/db/tenant-context';
import { Role, User } from '../access/models';
import { DriverProfile, Employee } from '../ops/models';

type Id = Types.ObjectId | string;

/** Active users of the current company whose role holds any of the permissions. */
export async function usersWithPermission(session: ClientSession | null, keys: PermissionKey[]): Promise<string[]> {
  const roles = await Role.find({ permissionKeys: { $in: keys } }).select('_id').session(session);
  if (!roles.length) return [];
  const users = await User.find({
    companyId: requireTenantContext().companyId,
    roleId: { $in: roles.map(role => role._id) },
    status: UserStatus.Active
  })
    .select('_id')
    .session(session);
  return users.map(user => String(user._id));
}

/** The given users who still hold any of the permissions. */
export async function stillPermitted(session: ClientSession | null, userIds: string[], keys: string[] | null | undefined): Promise<string[]> {
  if (!keys?.length) return userIds;
  const holders = new Set(await usersWithPermission(session, keys as PermissionKey[]));
  return userIds.filter(id => holders.has(id));
}

export async function employeeUserId(session: ClientSession | null, employeeId: Id | null | undefined): Promise<string[]> {
  if (!employeeId) return [];
  const employee = await Employee.findById(employeeId).select('userId').session(session);
  return employee?.userId ? [String(employee.userId)] : [];
}

export async function driverUserId(session: ClientSession | null, driverId: Id | null | undefined): Promise<string[]> {
  if (!driverId) return [];
  const profile = await DriverProfile.findById(driverId).select('employeeId').session(session);
  return employeeUserId(session, profile?.employeeId);
}

/**
 * Who hears about the outcome of an offer: the person who assigned it, or every dispatcher
 * when that person has left, was suspended, or lost the permission.
 */
export async function assignerOrDispatchers(session: ClientSession | null, assignedBy: string): Promise<string[]> {
  const dispatchers = await usersWithPermission(session, ['dispatch.assign']);
  return dispatchers.includes(assignedBy) ? [assignedBy] : dispatchers;
}
