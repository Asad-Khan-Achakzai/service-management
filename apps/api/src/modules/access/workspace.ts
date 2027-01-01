import { AppError } from '../../core/errors';
import { AttendanceSession, DriverProfile, Employee } from '../ops/models';
import { companyPolicies } from '../ops/master';
import { Company, Role, User } from './models';
import { sessionView } from './auth.service';
import type { Principal } from './principal';

const OPERATIONS_KEYS = [
  'services.view',
  'services.create',
  'services.edit',
  'dispatch.assign',
  'employees.manage',
  'attendance.view',
  'tracking.view',
  'customers.manage',
  'catalogue.manage'
];

export async function workspace(principal: Principal): Promise<unknown> {
  if (principal.realm === 'platform' && !principal.supportAccessId) {
    throw AppError.forbidden('Platform administration stays on the web in this release');
  }
  const user = await User.findById(principal.userId);
  if (!user) throw AppError.unauthenticated();
  const view = await sessionView(user, principal.supportAccessId ? {
    id: principal.supportAccessId,
    companyId: String(principal.companyId),
    expiresAt: '',
    readOnly: true
  } : null);
  const permissions = view.permissions.map(String);
  const hasOperations = permissions.some(key => OPERATIONS_KEYS.includes(key));
  let driverProfileId: string | null = null;
  let checkedIn = false;
  if (user.employeeId && user.companyId) {
    const profile = await DriverProfile.findOne({ employeeId: user.employeeId });
    if (profile) {
      driverProfileId = String(profile._id);
      checkedIn = Boolean(await AttendanceSession.findOne({ employeeId: user.employeeId, open: true }));
    }
  }
  const surfaces: Array<'operations' | 'driver'> = [];
  if (hasOperations) surfaces.push('operations');
  if (driverProfileId) surfaces.push('driver');
  const company = user.companyId ? await Company.findById(user.companyId) : null;
  const role = user.roleId ? await Role.findById(user.roleId) : null;
  const employee = user.employeeId ? await Employee.findById(user.employeeId).select('photoAttachmentId') : null;
  return {
    ...view,
    photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : view.photoAttachmentId ?? null,
    roleName: role?.name ?? null,
    hasDriverProfile: Boolean(driverProfileId),
    driverProfileId,
    employeeId: user.employeeId ? String(user.employeeId) : null,
    checkedIn,
    surfaces,
    landing: hasOperations ? 'operations' : driverProfileId ? 'driver' : 'none',
    capabilities: {
      createService: permissions.includes('services.create'),
      assign: permissions.includes('dispatch.assign'),
      review: permissions.includes('services.review'),
      discount: permissions.includes('services.discount'),
      recordPayment: permissions.includes('finance.payments.record'),
      manageSettings: permissions.includes('settings.manage'),
      team: permissions.includes('employees.manage') || permissions.includes('attendance.view') || permissions.includes('tracking.view'),
      driverActions: Boolean(driverProfileId)
    },
    policies: company ? await companyPolicies() : null,
    timezone: company?.timezone ?? null,
    currency: company?.currency ?? null
  };
}
