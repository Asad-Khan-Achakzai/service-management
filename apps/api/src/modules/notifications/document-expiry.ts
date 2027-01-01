import type { ClientSession } from 'mongoose';
import { withTransaction } from '../../core/db/transaction';
import { Notification } from '../access/models';
import { DriverProfile, Employee, RecordedDocument } from '../ops/models';
import { civilDateInZone, companyTimezone } from '../ops/timezone';
import { publishNotification } from './publish';
import { employeeUserId, usersWithPermission } from './recipients';
import { PushDelivery, WAITING } from './push.models';

const THRESHOLDS = [30, 7, 1, 0] as const;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

async function ownerUserIds(ownerType: string, ownerId: unknown): Promise<string[]> {
  if (ownerType === 'employee') return employeeUserId(null, ownerId as string);
  if (ownerType !== 'driver') return [];
  const profile = await DriverProfile.findById(ownerId).select('employeeId');
  if (profile) return employeeUserId(null, profile.employeeId);
  const employee = await Employee.findById(ownerId).select('userId');
  return employee?.userId ? [String(employee.userId)] : [];
}

async function cancelWaiting(session: ClientSession, documentIds: string[]): Promise<void> {
  if (!documentIds.length) return;
  const notes = await Notification.find({ type: 'document.expiring', subjectKey: { $in: documentIds.map(id => `document:${id}`) } })
    .select('_id')
    .session(session);
  if (!notes.length) return;
  await PushDelivery.updateMany(
    { notificationId: { $in: notes.map(row => row._id) }, status: { $in: WAITING } },
    { $set: { status: 'cancelled', reason: 'document_renewed', nextAttemptAt: null } },
    { session }
  );
}

/** Daily reminders at 30, 7 and 1 days before expiry, and on the expiry day, in the company timezone. */
export async function publishDocumentExpiry(): Promise<{ notified: number }> {
  const timeZone = await companyTimezone();
  const today = civilDateInZone(new Date(), timeZone);
  const rows = await RecordedDocument.find({ expiryDate: { $ne: null } });
  let notified = 0;
  for (const row of rows) {
    const expiry = row.expiryDate!.toISOString().slice(0, 10);
    const remaining = daysBetween(today, expiry);
    if (remaining < 0) continue;
    const newer = await RecordedDocument.findOne({
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      documentType: row.documentType,
      expiryDate: { $gt: row.expiryDate },
      _id: { $ne: row._id }
    }).select('_id');
    if (newer) continue;
    const due = THRESHOLDS.filter(threshold => remaining <= threshold);
    if (!due.length) continue;
    const managers = await usersWithPermission(null, ['documents.manage']);
    const owners = (await ownerUserIds(row.ownerType, row.ownerId)).filter(id => !managers.includes(id));
    for (const threshold of due) {
      const title = threshold === 0 ? 'Document expires today' : `Document expires in ${threshold} day${threshold === 1 ? '' : 's'}`;
      const notice = {
        type: 'document.expiring' as const,
        title,
        body: `${row.documentType} expires on ${expiry}.`,
        destination: { kind: 'my_documents' as const, id: String(row._id) },
        subjectKey: `document:${String(row._id)}`,
        context: { documentId: String(row._id), expiryDate: expiry, threshold },
        priority: threshold <= 1 ? ('high' as const) : undefined
      };
      await withTransaction(async session => {
        await publishNotification(session, {
          ...notice,
          dedupKey: `document:${String(row._id)}:${expiry}:${threshold}`,
          userIds: managers,
          requires: ['documents.manage']
        });
        await publishNotification(session, {
          ...notice,
          dedupKey: `document:${String(row._id)}:${expiry}:${threshold}`,
          userIds: owners
        });
      });
      notified += 1;
    }
  }
  return { notified };
}

/** A renewal replaces older reminders for the same owner and document type. */
export async function cancelSupersededDocumentAlerts(
  session: ClientSession,
  document: { _id: unknown; ownerType: string; ownerId: unknown; documentType: string; expiryDate?: Date | null }
): Promise<void> {
  if (!document.expiryDate) return;
  const older = await RecordedDocument.find({
    ownerType: document.ownerType,
    ownerId: document.ownerId,
    documentType: document.documentType,
    expiryDate: { $lt: document.expiryDate },
    _id: { $ne: document._id }
  }).session(session);
  await cancelWaiting(
    session,
    older.map(row => String(row._id))
  );
}

export async function cancelDocumentAlerts(session: ClientSession, documentId: string): Promise<void> {
  await cancelWaiting(session, [documentId]);
}
