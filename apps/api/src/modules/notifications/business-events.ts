import type { ClientSession } from 'mongoose';
import type { NotificationDestination, NotificationType, PermissionKey } from '@vsp/shared';
import { requireTenantContext } from '../../core/db/tenant-context';
import { ApprovalRequest } from '../access/models';
import { ownerUserIds } from '../access/notifications';
import { AttendanceCorrection, ExceptionalCheckIn, Expense, LeaveRequest, RecordedDocument, ServiceAssignment, ServiceJob } from '../ops/models';
import { publishNotification, type PublishInput } from './publish';
import { registerRelevance } from './relevance';
import { driverUserId, employeeUserId, usersWithPermission } from './recipients';

type Notice = Omit<PublishInput, 'userIds' | 'type'> & { type: NotificationType };

function scoped<T extends { session: (session: ClientSession | null) => T }>(query: T, session: ClientSession | null): T {
  return session ? query.session(session) : query;
}

export async function notifyPermission(session: ClientSession, permission: PermissionKey, notice: Notice): Promise<void> {
  await publishNotification(session, {
    ...notice,
    userIds: await usersWithPermission(session, [permission]),
    requires: notice.requires ?? [permission]
  });
}

export async function notifyEmployee(session: ClientSession, employeeId: unknown, notice: Notice): Promise<void> {
  await publishNotification(session, { ...notice, userIds: await employeeUserId(session, employeeId as string) });
}

export async function notifyDriver(session: ClientSession, driverId: unknown, notice: Notice): Promise<void> {
  await publishNotification(session, { ...notice, userIds: await driverUserId(session, driverId as string) });
}

export async function serviceAssigner(session: ClientSession, serviceId: unknown): Promise<string[]> {
  const service = await ServiceJob.findById(serviceId).session(session);
  if (!service?.currentAssignmentId) return [];
  const assignment = await ServiceAssignment.findById(service.currentAssignmentId).session(session);
  return assignment?.assignedBy ? [assignment.assignedBy] : [];
}

export function serviceDestination(serviceId: unknown): NotificationDestination {
  return { kind: 'service', id: String(serviceId) };
}

/** Company Admins hear about the change; the affected user is told even when they caused it. */
export async function notifyAccountSecurity(
  session: ClientSession,
  input: { userId: string; actorId?: string | null; title: string; body: string; dedupKey: string }
): Promise<void> {
  const owners = (await ownerUserIds(requireTenantContext().companyId, session)).map(String);
  await publishNotification(session, {
    type: 'account.security',
    dedupKey: input.dedupKey,
    userIds: owners,
    actorId: input.actorId,
    title: input.title,
    body: input.body,
    destination: { kind: 'admin_users' }
  });
  await publishNotification(session, {
    type: 'account.security',
    dedupKey: `${input.dedupKey}:self`,
    userIds: [input.userId],
    title: input.title,
    body: input.body,
    destination: { kind: 'inbox' }
  });
}

let registered = false;

/** Drop a waiting alert when the request it describes has already been decided. */
export function registerBusinessRelevance(): void {
  if (registered) return;
  registered = true;

  registerRelevance(['approval.requested'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(ApprovalRequest.findById(id).select('status'), session);
    return row?.status === 'pending';
  });

  registerRelevance(['leave.requested'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(LeaveRequest.findById(id).select('status'), session);
    return row?.status === 'pending';
  });

  registerRelevance(['attendance.correction_requested'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(AttendanceCorrection.findById(id).select('status'), session);
    return row?.status === 'pending';
  });

  registerRelevance(['attendance.exception_requested'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(ExceptionalCheckIn.findById(id).select('status'), session);
    return row?.status === 'pending';
  });

  registerRelevance(['expense.submitted'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(Expense.findById(id).select('status'), session);
    return row?.status === 'submitted';
  });

  registerRelevance(['expense.ready_to_post'], async (subject, session) => {
    const id = subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(Expense.findById(id).select('status'), session);
    return row?.status === 'approved';
  });

  registerRelevance(['service.review_required'], async (subject, session) => {
    const id = typeof subject.context?.serviceId === 'string' ? subject.context.serviceId : subject.subjectKey?.split(':')[1];
    if (!id) return false;
    const row = await scoped(ServiceJob.findById(id).select('status'), session);
    return row?.status === 'pending_review';
  });

  registerRelevance(['document.expiring'], async (subject, session) => {
    const id = typeof subject.context?.documentId === 'string' ? subject.context.documentId : null;
    const expiry = typeof subject.context?.expiryDate === 'string' ? subject.context.expiryDate : null;
    if (!id || !expiry) return false;
    const row = await scoped(RecordedDocument.findById(id), session);
    if (!row?.expiryDate) return false;
    if (row.expiryDate.toISOString().slice(0, 10) !== expiry) return false;
    const newer = await scoped(
      RecordedDocument.findOne({
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        documentType: row.documentType,
        expiryDate: { $gt: row.expiryDate },
        _id: { $ne: row._id }
      }).select('_id'),
      session
    );
    return !newer;
  });
}

registerBusinessRelevance();
