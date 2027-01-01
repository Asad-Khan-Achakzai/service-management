import { PROFILE_ATTACHMENT_CATEGORY } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { claimAttachment, releaseOwnedAttachment } from '../../core/files/media-claim';
import { User } from '../access/models';
import { Employee } from './models';

async function assertCanEditPhoto(actorId: string, employeeId: string, permissions: Set<string>): Promise<void> {
  if (permissions.has('employees.manage')) return;
  const user = await User.findById(actorId);
  if (user?.employeeId && String(user.employeeId) === employeeId) return;
  throw AppError.forbidden('You cannot change this employee photo');
}

export async function setEmployeePhoto(
  actorId: string,
  employeeId: string,
  attachmentId: string | null,
  permissions: Set<string>
): Promise<{ employeeId: string; photoAttachmentId: string | null }> {
  await assertCanEditPhoto(actorId, employeeId, permissions);
  const employee = await Employee.findById(employeeId);
  if (!employee) throw AppError.notFound();
  const previous = employee.photoAttachmentId ? String(employee.photoAttachmentId) : null;
  if (!attachmentId) {
    await withTransaction(async session => {
      const updated = await Employee.findOneAndUpdate(
        { _id: employeeId, photoAttachmentId: previous },
        { $set: { photoAttachmentId: null } },
        { session, new: true }
      );
      if (!updated) throw new AppError('CONFLICT', 'The employee photo changed. Try again.');
      await writeAudit(session, { action: 'employee.photo.remove', entityType: 'employee', entityId: employeeId });
    });
    await releaseOwnedAttachment(previous);
    return { employeeId, photoAttachmentId: null };
  }
  if (previous === attachmentId) return { employeeId, photoAttachmentId: previous };
  await withTransaction(async session => {
    await claimAttachment(session, {
      attachmentId,
      uploadedBy: actorId,
      category: PROFILE_ATTACHMENT_CATEGORY,
      ownerType: 'employee',
      ownerId: employeeId
    });
    const updated = await Employee.findOneAndUpdate(
      { _id: employeeId, photoAttachmentId: previous },
      { $set: { photoAttachmentId: attachmentId } },
      { session, new: true }
    );
    if (!updated) throw new AppError('CONFLICT', 'The employee photo changed. Try again.');
    await writeAudit(session, { action: 'employee.photo.set', entityType: 'employee', entityId: employeeId, after: { photoAttachmentId: attachmentId } });
  });
  if (previous && previous !== attachmentId) await releaseOwnedAttachment(previous);
  return { employeeId, photoAttachmentId: attachmentId };
}

export async function setOwnEmployeePhoto(
  actorId: string,
  attachmentId: string | null,
  permissions: Set<string>
): Promise<{ employeeId: string; photoAttachmentId: string | null }> {
  const user = await User.findById(actorId);
  if (!user?.employeeId) throw new AppError('BUSINESS_RULE', 'This login is not linked to an employee');
  return setEmployeePhoto(actorId, String(user.employeeId), attachmentId, permissions);
}
