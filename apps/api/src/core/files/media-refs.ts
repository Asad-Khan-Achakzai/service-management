import { Company } from '../../modules/access/models';
import {
  Asset,
  AttendanceCorrection,
  AttendanceSession,
  ExceptionalCheckIn,
  Employee,
  Expense,
  FleetVehicle,
  LeaveRequest,
  RecordedDocument,
  ServiceJob
} from '../../modules/ops/models';

/** True when any business record still points at this attachment. */
export async function attachmentIsReferenced(attachmentId: string): Promise<boolean> {
  const checks = await Promise.all([
    Employee.exists({ photoAttachmentId: attachmentId }),
    Company.exists({ logoAttachmentId: attachmentId }),
    FleetVehicle.exists({ photoAttachmentId: attachmentId }),
    Asset.exists({ photoAttachmentId: attachmentId }),
    RecordedDocument.exists({ attachmentId }),
    Expense.exists({ receiptAttachmentIds: attachmentId }),
    LeaveRequest.exists({ attachmentIds: attachmentId }),
    AttendanceCorrection.exists({ attachmentIds: attachmentId }),
    ServiceJob.exists({ $or: [{ intakeAttachmentIds: attachmentId }, { photoAttachmentIds: attachmentId }] }),
    AttendanceSession.exists({ selfieAttachmentId: attachmentId }),
    ExceptionalCheckIn.exists({ selfieAttachmentId: attachmentId })
  ]);
  return checks.some(Boolean);
}
