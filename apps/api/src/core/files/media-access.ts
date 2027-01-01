import {
  ASSET_PHOTO_CATEGORY,
  EXPENSE_ATTACHMENT_CATEGORY,
  LOGO_ATTACHMENT_CATEGORY,
  PROFILE_ATTACHMENT_CATEGORY,
  RECORD_DOCUMENT_CATEGORY,
  SELFIE_ATTACHMENT_CATEGORY,
  VEHICLE_PHOTO_CATEGORY,
  WORKFORCE_ATTACHMENT_CATEGORY
} from '@vsp/shared';
import type { AttachmentDoc } from './attachment.model';
import { User } from '../../modules/access/models';
import {
  AttendanceCorrection,
  DriverProfile,
  Employee,
  Expense,
  FleetVehicle,
  LeaveRequest,
  RecordedDocument,
  ServiceJob
} from '../../modules/ops/models';

function hasAny(permissions: Set<string>, keys: string[]): boolean {
  return keys.some(key => permissions.has(key));
}

async function callerEmployeeId(who: string): Promise<string | null> {
  const user = await User.findById(who);
  return user?.employeeId ? String(user.employeeId) : null;
}

async function canSeeEmployee(who: string, employeeId: string, permissions: Set<string>): Promise<boolean> {
  const own = await callerEmployeeId(who);
  if (own && own === employeeId) return true;
  if (hasAny(permissions, ['employees.manage', 'attendance.view', 'attendance.decide', 'dispatch.assign', 'tracking.view', 'services.view', 'services.create', 'services.edit'])) {
    return Boolean(await Employee.findById(employeeId).select('_id'));
  }
  if (!own) return false;
  const profile = await DriverProfile.findOne({ employeeId: own }).select('_id');
  if (!profile) return false;
  return Boolean(await Employee.findById(employeeId).select('_id'));
}

async function canReadServiceFile(who: string, ownerId: string, permissions: Set<string>): Promise<boolean> {
  const service = await ServiceJob.findById(ownerId);
  if (!service) return false;
  if (hasAny(permissions, ['services.view', 'services.create', 'dispatch.assign', 'services.edit'])) return true;
  const employeeId = await callerEmployeeId(who);
  if (!employeeId) return false;
  const profile = await DriverProfile.findOne({ employeeId });
  return Boolean(profile && String(service.currentDriverId) === String(profile._id));
}

async function canReadDocument(row: AttachmentDoc & { _id: unknown }, permissions: Set<string>): Promise<boolean> {
  if (!permissions.has('documents.view')) return false;
  const document = await RecordedDocument.findOne({ attachmentId: row._id });
  if (!document) return false;
  if (document.ownerType === 'employee' || document.ownerType === 'driver') return true;
  if (document.ownerType === 'vehicle' || document.ownerType === 'fleet') return permissions.has('fleet.manage');
  if (document.ownerType === 'asset') return permissions.has('assets.manage');
  return permissions.has('employees.manage') || permissions.has('fleet.manage') || permissions.has('assets.manage');
}

async function canReadExpenseReceipt(who: string, ownerId: string, permissions: Set<string>): Promise<boolean> {
  const expense = await Expense.findById(ownerId);
  if (!expense) return false;
  if (expense.submittedBy === who) return true;
  return permissions.has('expenses.approve') || permissions.has('expenses.post');
}

async function canReadWorkforce(who: string, ownerType: string | null, ownerId: string, permissions: Set<string>): Promise<boolean> {
  if (permissions.has('attendance.decide')) return true;
  const employeeId = await callerEmployeeId(who);
  if (!employeeId) return false;
  if (ownerType === 'leave') {
    const leave = await LeaveRequest.findById(ownerId);
    return Boolean(leave && String(leave.employeeId) === employeeId);
  }
  if (ownerType === 'correction') {
    const correction = await AttendanceCorrection.findById(ownerId);
    return Boolean(correction && String(correction.employeeId) === employeeId);
  }
  return false;
}

export async function canReadAttachment(
  who: string,
  row: AttachmentDoc & { _id: unknown },
  permissions: Set<string>,
  supportReadOnly = false
): Promise<boolean> {
  if (row.sensitive || row.category === SELFIE_ATTACHMENT_CATEGORY) {
    return row.uploadedBy === who || permissions.has('attendance.view') || permissions.has('attendance.decide');
  }
  if (!row.ownerId) return row.uploadedBy === who;

  if (row.category === PROFILE_ATTACHMENT_CATEGORY || row.ownerType === 'employee') {
    return canSeeEmployee(who, String(row.ownerId), permissions);
  }
  if (row.category === LOGO_ATTACHMENT_CATEGORY || row.ownerType === 'company') return true;
  if (row.category === VEHICLE_PHOTO_CATEGORY || row.ownerType === 'vehicle') {
    if (permissions.has('fleet.manage')) return true;
    const employeeId = await callerEmployeeId(who);
    if (!employeeId) return false;
    const profile = await DriverProfile.findOne({ employeeId });
    if (!profile) return false;
    const vehicle = await FleetVehicle.findById(row.ownerId);
    return Boolean(vehicle?.assignedDriverId && String(vehicle.assignedDriverId) === String(profile._id));
  }
  if (row.category === ASSET_PHOTO_CATEGORY || row.ownerType === 'asset') return permissions.has('assets.manage');
  if (row.category === RECORD_DOCUMENT_CATEGORY || row.ownerType === 'document') return canReadDocument(row, permissions);
  if (row.ownerType === 'service') return canReadServiceFile(who, String(row.ownerId), permissions);
  if (row.category === EXPENSE_ATTACHMENT_CATEGORY || row.ownerType === 'expense') {
    if (supportReadOnly) return Boolean(await Expense.findById(row.ownerId).select('_id'));
    return canReadExpenseReceipt(who, String(row.ownerId), permissions);
  }
  if (row.category === WORKFORCE_ATTACHMENT_CATEGORY || row.ownerType === 'leave' || row.ownerType === 'correction') {
    return canReadWorkforce(who, row.ownerType, String(row.ownerId), permissions);
  }
  return row.uploadedBy === who;
}
