import {
  ASSET_PHOTO_CATEGORY,
  LOGO_ATTACHMENT_CATEGORY,
  RECORD_DOCUMENT_CATEGORY,
  VEHICLE_PHOTO_CATEGORY
} from '@vsp/shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { requireTenantContext } from '../../core/db/tenant-context';
import { claimAttachment, releaseOwnedAttachment } from '../../core/files/media-claim';
import { Company } from '../access/models';
import { Asset, DriverProfile, Employee, FleetVehicle, RecordedDocument } from './models';
import { cancelDocumentAlerts, cancelSupersededDocumentAlerts } from '../notifications/document-expiry';

async function replacePhoto(input: {
  actorId: string;
  attachmentId: string | null;
  category: string;
  ownerType: string;
  ownerId: string;
  previous: string | null;
  apply: (next: string | null) => Promise<boolean>;
}): Promise<string | null> {
  if (!input.attachmentId) {
    await withTransaction(async session => {
      const ok = await input.apply(null);
      if (!ok) throw new AppError('CONFLICT', 'The photo changed. Try again.');
      await writeAudit(session, { action: `${input.ownerType}.photo.remove`, entityType: input.ownerType, entityId: input.ownerId });
    });
    await releaseOwnedAttachment(input.previous);
    return null;
  }
  if (input.previous === input.attachmentId) return input.previous;
  await withTransaction(async session => {
    await claimAttachment(session, {
      attachmentId: input.attachmentId!,
      uploadedBy: input.actorId,
      category: input.category,
      ownerType: input.ownerType,
      ownerId: input.ownerId
    });
    const ok = await input.apply(input.attachmentId);
    if (!ok) throw new AppError('CONFLICT', 'The photo changed. Try again.');
    await writeAudit(session, { action: `${input.ownerType}.photo.set`, entityType: input.ownerType, entityId: input.ownerId, after: { photoAttachmentId: input.attachmentId } });
  });
  if (input.previous && input.previous !== input.attachmentId) await releaseOwnedAttachment(input.previous);
  return input.attachmentId;
}

export async function setCompanyLogo(actorId: string, attachmentId: string | null): Promise<{ logoAttachmentId: string | null }> {
  const companyId = String(requireTenantContext().companyId);
  const company = await Company.findById(companyId);
  if (!company) throw AppError.notFound();
  const previous = company.logoAttachmentId ? String(company.logoAttachmentId) : null;
  const logoAttachmentId = await replacePhoto({
    actorId,
    attachmentId,
    category: LOGO_ATTACHMENT_CATEGORY,
    ownerType: 'company',
    ownerId: companyId,
    previous,
    apply: async next => Boolean(await Company.findOneAndUpdate({ _id: companyId, logoAttachmentId: previous }, { $set: { logoAttachmentId: next } }))
  });
  return { logoAttachmentId };
}

export async function setVehiclePhoto(actorId: string, vehicleId: string, attachmentId: string | null): Promise<{ photoAttachmentId: string | null }> {
  const vehicle = await FleetVehicle.findById(vehicleId);
  if (!vehicle) throw AppError.notFound();
  const previous = vehicle.photoAttachmentId ? String(vehicle.photoAttachmentId) : null;
  const photoAttachmentId = await replacePhoto({
    actorId,
    attachmentId,
    category: VEHICLE_PHOTO_CATEGORY,
    ownerType: 'vehicle',
    ownerId: vehicleId,
    previous,
    apply: async next => Boolean(await FleetVehicle.findOneAndUpdate({ _id: vehicleId, photoAttachmentId: previous }, { $set: { photoAttachmentId: next } }))
  });
  return { photoAttachmentId };
}

export async function setAssetPhoto(actorId: string, assetId: string, attachmentId: string | null): Promise<{ photoAttachmentId: string | null }> {
  const asset = await Asset.findById(assetId);
  if (!asset) throw AppError.notFound();
  const previous = asset.photoAttachmentId ? String(asset.photoAttachmentId) : null;
  const photoAttachmentId = await replacePhoto({
    actorId,
    attachmentId,
    category: ASSET_PHOTO_CATEGORY,
    ownerType: 'asset',
    ownerId: assetId,
    previous,
    apply: async next => Boolean(await Asset.findOneAndUpdate({ _id: assetId, photoAttachmentId: previous }, { $set: { photoAttachmentId: next } }))
  });
  return { photoAttachmentId };
}

function publicDocument(row: { _id: unknown; ownerType: string; ownerId: unknown; documentType: string; number?: string | null; expiryDate?: Date | null; attachmentId?: unknown }) {
  return {
    id: String(row._id),
    ownerType: row.ownerType,
    ownerId: String(row.ownerId),
    documentType: row.documentType,
    number: row.number ?? null,
    expiryDate: row.expiryDate ? row.expiryDate.toISOString().slice(0, 10) : null,
    attachmentId: row.attachmentId ? String(row.attachmentId) : null
  };
}

async function assertDocumentOwner(ownerType: string, ownerId: string, permissions: Set<string>, write: boolean): Promise<void> {
  if (write && !permissions.has('documents.manage')) throw AppError.forbidden();
  if (!write && !permissions.has('documents.view')) throw AppError.forbidden();
  if (ownerType === 'employee' || ownerType === 'driver') {
    if (ownerType === 'employee' && !(await Employee.findById(ownerId))) throw AppError.notFound();
    if (ownerType === 'driver' && !(await DriverProfile.findById(ownerId)) && !(await Employee.findById(ownerId))) throw AppError.notFound();
    return;
  }
  if (ownerType === 'vehicle' || ownerType === 'fleet') {
    if (!permissions.has('fleet.manage')) throw AppError.forbidden();
    if (!(await FleetVehicle.findById(ownerId))) throw AppError.notFound();
    return;
  }
  if (ownerType === 'asset') {
    if (!permissions.has('assets.manage')) throw AppError.forbidden();
    if (!(await Asset.findById(ownerId))) throw AppError.notFound();
    return;
  }
  throw new AppError('VALIDATION', 'Documents can belong to an employee, driver, vehicle, or asset');
}

export async function addRecordedDocument(
  actorId: string,
  permissions: Set<string>,
  input: { ownerType: string; ownerId: string; documentType: string; number?: string; expiryDate?: string; attachmentId?: string }
): Promise<unknown> {
  await assertDocumentOwner(input.ownerType, input.ownerId, permissions, true);
  return withTransaction(async session => {
    const created = await RecordedDocument.create(
      [{
        ownerType: input.ownerType,
        ownerId: input.ownerId,
        documentType: input.documentType,
        number: input.number ?? null,
        expiryDate: input.expiryDate ? new Date(input.expiryDate) : null,
        attachmentId: null
      }] as any,
      { session, ordered: true }
    );
    const document = created[0] as { _id: unknown };
    if (input.attachmentId) {
      await claimAttachment(session, {
        attachmentId: input.attachmentId,
        uploadedBy: actorId,
        category: RECORD_DOCUMENT_CATEGORY,
        ownerType: 'document',
        ownerId: String(document._id)
      });
      await RecordedDocument.updateOne({ _id: document._id }, { $set: { attachmentId: input.attachmentId } }, { session });
    }
    await writeAudit(session, { action: 'document.create', entityType: 'document', entityId: String(document._id) });
    const saved = await RecordedDocument.findById(document._id).session(session);
    await cancelSupersededDocumentAlerts(session, saved!);
    return publicDocument(saved!);
  });
}

export async function listRecordedDocuments(permissions: Set<string>, ownerType?: string, ownerId?: string): Promise<unknown[]> {
  if (!permissions.has('documents.view')) throw AppError.forbidden();
  const filter: Record<string, unknown> = {};
  if (ownerType) filter.ownerType = ownerType;
  if (ownerId) filter.ownerId = ownerId;
  if (ownerType && ownerId) await assertDocumentOwner(ownerType, ownerId, permissions, false);
  else if (!permissions.has('employees.manage') && !permissions.has('fleet.manage') && !permissions.has('assets.manage')) {
    throw AppError.forbidden();
  }
  const rows = await RecordedDocument.find(filter).sort({ createdAt: -1 }).limit(200);
  const visible = [];
  for (const row of rows) {
    try {
      await assertDocumentOwner(row.ownerType, String(row.ownerId), permissions, false);
      visible.push(publicDocument(row));
    } catch {
      // Hide documents the caller cannot open.
    }
  }
  return visible;
}

export async function deleteRecordedDocument(permissions: Set<string>, id: string): Promise<{ deleted: true }> {
  const row = await RecordedDocument.findById(id);
  if (!row) throw AppError.notFound();
  await assertDocumentOwner(row.ownerType, String(row.ownerId), permissions, true);
  const attachmentId = row.attachmentId ? String(row.attachmentId) : null;
  await withTransaction(async session => {
    await RecordedDocument.deleteOne({ _id: id }).session(session);
    await cancelDocumentAlerts(session, id);
  });
  await releaseOwnedAttachment(attachmentId);
  return { deleted: true };
}

export async function driverAssignedVehicle(userEmployeeId: string | null): Promise<unknown> {
  if (!userEmployeeId) return null;
  const profile = await DriverProfile.findOne({ employeeId: userEmployeeId });
  if (!profile) return null;
  const vehicle = await FleetVehicle.findOne({ assignedDriverId: profile._id });
  if (!vehicle) return null;
  return {
    id: String(vehicle._id),
    name: vehicle.name,
    registration: vehicle.registration,
    photoAttachmentId: vehicle.photoAttachmentId ? String(vehicle.photoAttachmentId) : null
  };
}
