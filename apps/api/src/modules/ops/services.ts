import { Types, type ClientSession } from 'mongoose';
import {
  ACCOUNT,
  AssignmentState,
  PaymentStatus,
  ServiceStatus,
  TipCustody,
  TipStatus,
  assertMinor,
  canTransition,
  commissionMinor,
  haversineKm,
  priceService,
  rankDrivers,
  ATTACHMENT_LIMITS,
  INTAKE_ATTACHMENT_CATEGORY,
  COMPLETION_ATTACHMENT_CATEGORY,
  kindLimit,
  type PricingMethod
} from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { enqueueJob } from '../../core/queue/work-queue';
import { closeOfferAlert, openOfferAlert, publishDriverLoss, publishOfferOutcome } from '../offers/offer-alerts';
import { notifyDriver, notifyPermission, serviceAssigner, serviceDestination } from '../notifications/business-events';
import { publishNotification } from '../notifications/publish';
import { driverUserId } from '../notifications/recipients';
import { assertDriverAlertable, readinessForDrivers } from '../offers/readiness';
import type { OfferCloseReason } from '../offers/offer-alert.model';
import { User } from '../access/models';
import { postJournal } from './ledger';
import { companyPolicies } from './master';
import type { CompanyPolicies } from './policies';
import { dispatchEligibility } from './attendance-closeout';
import { recomputeDriverTracking } from './tracking';
import { civilDateInZone, companyTimezone, companyToday } from './timezone';
import { normalizePhone } from '../access/phone';
import { combineFilters, cursorFilter, pageResult, type CursorPage } from '../../core/http/list-query';
import { Attachment } from '../../core/files/attachment.model';
import { prepareNotes } from '../../core/files/notes-html';
import { kindFromMime } from '../../core/files/inspect-upload';
import {
  AttendanceSession,
  CommissionEntry,
  CompensationAgreement,
  Customer,
  CustomerVehicle,
  DriverLiveState,
  DriverOpenItem,
  DriverProfile,
  Employee,
  ServiceAssignment,
  ServiceEvent,
  ServiceJob,
  ServiceType,
  ServiceTypeVersion,
  Tip,
  Payment,
  type AssignmentDoc
} from './models';

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}
async function today(): Promise<string> {
  return companyToday();
}
function actorId(): string {
  return requireTenantContext().actor.id ?? 'user';
}

export function publicService(service: {
  _id: unknown;
  reference: string;
  status: string;
  version: number;
  title?: string | null;
  typeSnapshot?: unknown;
  pricingSnapshot: unknown;
  customerSnapshot?: unknown;
  contactPhone?: unknown;
  location?: unknown;
  destination?: unknown;
  distanceKm?: number | null;
  paymentStatus: string;
  recognisedMinor: number;
  appliedMinor: number;
  depositMinor: number;
  currentDriverId?: Types.ObjectId | null;
  currentAssignmentId?: Types.ObjectId | null;
  customerVehicleId?: Types.ObjectId | null;
  photoAttachmentIds?: Types.ObjectId[];
  intakeAttachmentIds?: Types.ObjectId[];
  civilDate: string;
  notes?: string | null;
  notesFormat?: string | null;
  notesPlain?: string | null;
}) {
  const typeName = service.typeSnapshot && typeof service.typeSnapshot === 'object' && 'name' in service.typeSnapshot
    ? String((service.typeSnapshot as { name?: string }).name ?? '')
    : '';
  return {
    id: String(service._id),
    reference: service.reference,
    status: service.status,
    version: service.version,
    title: service.title?.trim() || typeName || null,
    type: service.typeSnapshot,
    pricing: service.pricingSnapshot,
    customer: service.customerSnapshot ?? null,
    contactPhone: service.contactPhone ?? null,
    location: service.location ?? null,
    destination: service.destination ?? null,
    distanceKm: service.distanceKm ?? null,
    paymentStatus: service.paymentStatus,
    recognisedMinor: service.recognisedMinor,
    appliedMinor: service.appliedMinor,
    depositMinor: service.depositMinor,
    currentDriverId: service.currentDriverId ? String(service.currentDriverId) : null,
    currentAssignmentId: service.currentAssignmentId ? String(service.currentAssignmentId) : null,
    customerVehicleId: service.customerVehicleId ? String(service.customerVehicleId) : null,
    photoAttachmentIds: (service.photoAttachmentIds ?? []).map(id => String(id)),
    intakeAttachmentIds: (service.intakeAttachmentIds ?? []).map(id => String(id)),
    civilDate: service.civilDate,
    notes: service.notes ?? null,
    notesFormat: service.notesFormat === 'html' ? 'html' : 'plain',
    notesPlain: service.notesPlain ?? (service.notesFormat === 'html' ? null : service.notes ?? null)
  };
}

async function runInSession<T>(session: ClientSession | undefined, fn: (session: ClientSession) => Promise<T>): Promise<T> {
  if (session) return fn(session);
  return withTransaction(fn);
}

function intakeBodyFromService(service: { _id: unknown; reference: string; status: string; version: number }, intent: 'draft' | 'queue' | 'assign') {
  if (intent === 'draft' || service.status === ServiceStatus.Draft) {
    return { serviceId: String(service._id), reference: service.reference, status: 'draft', version: service.version, assignmentResult: 'draft', driverAccepted: false };
  }
  return {
    serviceId: String(service._id),
    reference: service.reference,
    status: 'pending_assignment',
    version: service.version,
    assignmentId: null,
    assignmentResult: 'queued',
    driverAccepted: false
  };
}

export async function claimIntakeAttachments(
  session: ClientSession,
  who: string,
  serviceId: string,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return;
  if (ids.length > ATTACHMENT_LIMITS.combinedCount) throw new AppError('VALIDATION', 'A service can have at most 12 intake attachments');
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) throw new AppError('VALIDATION', 'Intake attachment ids must be unique');
  const counts = { image: 0, video: 0, audio: 0, document: 0 };
  let total = 0;
  for (const id of unique) {
    const attached = await Attachment.findOneAndUpdate(
      {
        _id: id,
        uploadedBy: who,
        category: INTAKE_ATTACHMENT_CATEGORY,
        $or: [{ ownerId: null }, { ownerType: 'service', ownerId: serviceId }]
      },
      { $set: { ownerType: 'service', ownerId: serviceId, claimedAt: new Date() } },
      { session, new: true }
    );
    if (!attached) throw new AppError('VALIDATION', 'An intake attachment is missing or cannot be claimed');
    const kind = kindFromMime(attached.mime, attached.kind);
    if (!kind) throw new AppError('VALIDATION', 'An intake attachment has an unsupported type');
    counts[kind] += 1;
    total += attached.size;
    const limit = kindLimit(kind);
    if (counts[kind] > limit.maxCount) throw new AppError('VALIDATION', `Too many ${kind} attachments`);
    if (attached.size > limit.maxBytes) throw new AppError('VALIDATION', 'An intake attachment exceeds its size limit');
    if (limit.maxDurationSec != null && attached.durationMs != null && attached.durationMs > limit.maxDurationSec * 1000) {
      throw new AppError('VALIDATION', 'An intake attachment exceeds its duration limit');
    }
  }
  if (total > ATTACHMENT_LIMITS.combinedBytes) throw new AppError('VALIDATION', 'Intake attachments exceed 50 MB');
}

export async function intakeAttachmentMeta(ids: Types.ObjectId[] | undefined): Promise<unknown[]> {
  if (!ids?.length) return [];
  const rows = await Attachment.find({ _id: { $in: ids } });
  const byId = new Map(rows.map(row => [String(row._id), row]));
  return ids.map(id => {
    const row = byId.get(String(id));
    if (!row) return { id: String(id), missing: true };
    return {
      id: String(row._id),
      mime: row.mime,
      size: row.size,
      kind: row.kind ?? kindFromMime(row.mime, row.kind),
      originalName: row.originalName ?? null,
      durationMs: row.durationMs ?? null,
      category: row.category
    };
  });
}

export async function overlayLiveAssignment(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const serviceId = typeof body.serviceId === 'string' ? body.serviceId : null;
  if (!serviceId) return body;
  const service = await ServiceJob.findById(serviceId);
  if (!service) return body;
  const assignment = await ServiceAssignment.findOne({
    serviceId: service._id,
    role: 'primary',
    state: { $in: [AssignmentState.Offered, AssignmentState.Accepted] }
  });
  if (assignment && assignment.state === AssignmentState.Offered) {
    return {
      ...body,
      status: service.status,
      version: service.version,
      assignmentId: String(assignment._id),
      assignmentState: 'offered',
      expiresAt: assignment.expiresAt,
      assignmentResult: 'offer_sent',
      driverAccepted: false
    };
  }
  if (assignment && assignment.state === AssignmentState.Accepted) {
    return {
      ...body,
      status: service.status,
      version: service.version,
      assignmentId: String(assignment._id),
      assignmentState: 'accepted',
      assignmentResult: 'offer_sent',
      driverAccepted: true
    };
  }
  return {
    ...body,
    status: service.status === ServiceStatus.Draft ? 'draft' : service.status,
    version: service.version,
    assignmentId: null,
    assignmentResult: service.status === ServiceStatus.Draft ? 'draft' : 'queued',
    driverAccepted: false
  };
}

export async function recoverExistingAssignment(serviceId: string): Promise<unknown | null> {
  const service = await ServiceJob.findById(serviceId);
  if (!service) return null;
  const assignment = await ServiceAssignment.findOne({
    serviceId: service._id,
    role: 'primary',
    state: { $in: [AssignmentState.Offered, AssignmentState.Accepted] }
  });
  if (!assignment) return null;
  return { id: String(assignment._id), serviceId, status: service.status, expiresAt: assignment.expiresAt };
}

type PlaceInput = { address?: string; lat?: number; lng?: number };

function hasValidCoordinates(place?: PlaceInput | { coordinates?: number[] } | null): boolean {
  if (!place) return false;
  if ('coordinates' in place && Array.isArray(place.coordinates) && place.coordinates.length >= 2) {
    const lng = Number(place.coordinates[0]);
    const lat = Number(place.coordinates[1]);
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  }
  const lat = 'lat' in place ? place.lat : undefined;
  const lng = 'lng' in place ? place.lng : undefined;
  return lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function agreedPriceSnapshot(amountMinor: number, priceEntered: boolean) {
  const net = assertMinor(amountMinor, 'agreedPrice');
  if (net < 0) throw new AppError('VALIDATION', 'Agreed price cannot be negative');
  return {
    lines: [{ label: 'Agreed price', amountMinor: net }],
    grossMinor: net,
    discountMinor: 0,
    taxMinor: 0,
    netMinor: net,
    source: 'agreed',
    priceEntered
  };
}

function contactPhoneValue(raw?: string | null) {
  const value = raw?.trim();
  if (!value) return null;
  return { raw: value, normalized: normalizePhone(value) };
}

function isDispatchService(service: { title?: string | null; pricingSnapshot?: { source?: string } | null }) {
  return Boolean(service.title?.trim()) || service.pricingSnapshot?.source === 'agreed';
}

export async function createService(input: {
  serviceTypeId?: string;
  title?: string;
  customerId?: string;
  customerVehicleId?: string;
  customerName?: string;
  distanceKm?: number;
  discountMinor?: number;
  attributes?: Record<string, unknown>;
  location?: PlaceInput;
  destination?: PlaceInput;
  notes?: string;
  notesFormat?: 'plain' | 'html';
  contactPhone?: string;
  agreedPriceMinor?: number;
  intakeAttachmentIds?: string[];
}, options: { canDiscount?: boolean; contract?: 'legacy' | 'dispatch'; intent?: 'draft' | 'queue' | 'assign'; session?: ClientSession; intakeIdempotencyKey?: string; uploadedBy?: string } = {}): Promise<unknown> {
  const dispatch = options.contract === 'dispatch' || input.agreedPriceMinor != null || Boolean(input.title?.trim());
  const draft = options.intent === 'draft' || (!options.intent && !dispatch);
  if (!dispatch && !input.serviceTypeId) throw new AppError('VALIDATION', 'Service type is required');
  if (dispatch && !draft && !input.title?.trim()) throw new AppError('VALIDATION', 'Service title is required');
  if (dispatch && !draft && !hasValidCoordinates(input.location)) throw new AppError('VALIDATION', 'Service location coordinates are required');
  if (dispatch && !draft && input.agreedPriceMinor == null) throw new AppError('VALIDATION', 'Agreed price is required');
  if (input.location && (input.location.lat != null || input.location.lng != null) && !hasValidCoordinates(input.location)) {
    throw new AppError('VALIDATION', 'Service location coordinates are invalid');
  }
  if (input.destination && (input.destination.lat != null || input.destination.lng != null) && !hasValidCoordinates(input.destination)) {
    throw new AppError('VALIDATION', 'Destination coordinates are invalid');
  }
  let type = null;
  let version = null;
  if (input.serviceTypeId) {
    type = await ServiceType.findById(input.serviceTypeId);
    if (!type?.currentVersionId) throw AppError.notFound('Service type not found');
    version = await ServiceTypeVersion.findById(type.currentVersionId);
    if (!version) throw AppError.notFound('Service type version not found');
  }
  const rules = await companyPolicies();
  const requirements = (version?.requirements ?? {}) as { pickup?: boolean; destination?: boolean; vehicle?: boolean };
  if ((input.discountMinor ?? 0) > 0 && options.canDiscount === false) throw AppError.forbidden('Discount requires permission');
  if (!dispatch && requirements.vehicle && !input.customerVehicleId) throw new AppError('VALIDATION', 'This service requires a customer vehicle');
  if (input.customerVehicleId) {
    if (!input.customerId) throw new AppError('VALIDATION', 'A vehicle requires a customer');
    const vehicle = await CustomerVehicle.findById(input.customerVehicleId);
    if (!vehicle || String(vehicle.customerId) !== input.customerId) throw new AppError('VALIDATION', 'That vehicle does not belong to the selected customer');
  }
  if (!dispatch && requirements.pickup && !input.location?.address && input.location?.lat == null) throw new AppError('VALIDATION', 'This service requires a pickup location');
  if (!dispatch && requirements.destination && !input.destination?.address && input.destination?.lat == null) throw new AppError('VALIDATION', 'This service requires a destination');
  if (!dispatch && version) {
    for (const field of version.fields as { key: string; required: boolean }[]) {
      if (field.required && (input.attributes?.[field.key] == null || input.attributes[field.key] === '')) throw new AppError('VALIDATION', `Missing required field ${field.key}`);
    }
  }
  const quote = dispatch
    ? agreedPriceSnapshot(input.agreedPriceMinor ?? 0, input.agreedPriceMinor != null)
    : {
        ...priceService({
          method: version!.pricing.method as PricingMethod,
          defaultChargeMinor: version!.pricing.defaultChargeMinor,
          perKmMinor: version!.pricing.perKmMinor,
          distanceKm: input.distanceKm,
          discountMinor: input.discountMinor,
          taxRateBps: rules.taxMode === 'exclusive' ? rules.taxRateBps : 0
        }),
        source: 'catalogue',
        priceEntered: true
      };
  let customerSnapshot = null;
  if (input.customerId) {
    const customer = await Customer.findById(input.customerId);
    if (!customer) throw AppError.notFound('Customer not found');
    customerSnapshot = { name: customer.name, phones: customer.phones, isCreditCustomer: customer.isCreditCustomer };
  } else if (input.customerName?.trim()) {
    customerSnapshot = { name: input.customerName.trim() };
  }
  const reference = formatReference('SRV', await nextSeq(companyId(), 'service'));
  const point = (place?: PlaceInput) =>
    place ? { address: place.address ?? null, coordinates: place.lat != null && place.lng != null ? [place.lng, place.lat] : undefined } : null;
  const title = input.title?.trim() || null;
  const prepared = prepareNotes({ notes: input.notes, notesFormat: input.notesFormat });
  return runInSession(options.session, async session => {
    const created = await ServiceJob.create(
      [
        {
          reference,
          status: ServiceStatus.Draft,
          version: 0,
          title,
          serviceTypeId: type?._id ?? null,
          typeVersionId: version?._id ?? null,
          typeSnapshot: type && version ? { name: type.name, code: type.code, version: version.version, pricing: version.pricing, requirements: version.requirements, reviewRequired: version.reviewRequired, fields: version.fields } : null,
          customerId: input.customerId ?? null,
          customerVehicleId: input.customerVehicleId ?? null,
          customerSnapshot,
          contactPhone: contactPhoneValue(input.contactPhone),
          location: point(input.location),
          destination: point(input.destination),
          distanceKm: input.distanceKm ?? null,
          attributes: input.attributes ?? {},
          pricingSnapshot: quote,
          notes: prepared.notes,
          notesFormat: prepared.notesFormat,
          notesPlain: prepared.notesPlain,
          intakeAttachmentIds: [],
          intakeIdempotencyKey: options.intakeIdempotencyKey ?? null,
          paymentStatus: PaymentStatus.Unpaid,
          recognisedMinor: 0,
          appliedMinor: 0,
          depositMinor: 0,
          refundedMinor: 0,
          recognitionSeq: 1,
          civilDate: await today()
        }
      ] as any,
      { session, ordered: true }
    );
    const service = created[0] as { _id: Types.ObjectId };
    const intakeIds = input.intakeAttachmentIds ?? [];
    if (intakeIds.length) {
      await claimIntakeAttachments(session, options.uploadedBy ?? actorId(), String(service._id), intakeIds);
      await ServiceJob.updateOne({ _id: service._id }, { $set: { intakeAttachmentIds: intakeIds } }, { session });
    }
    await ServiceEvent.create([{ serviceId: service._id, type: 'created', toStatus: ServiceStatus.Draft, actorId: actorId(), at: new Date() }] as any, { session, ordered: true });
    await writeAudit(session, { action: 'service.create', entityType: 'service', entityId: String(service._id), after: { reference, netMinor: quote.netMinor } });
    return { id: String(service._id), reference, status: ServiceStatus.Draft, pricing: quote, version: 0 };
  });
}

const ACTIVE_DRIVER_STATUSES = [
  ServiceStatus.Assigned,
  ServiceStatus.Accepted,
  ServiceStatus.EnRoute,
  ServiceStatus.Arrived,
  ServiceStatus.InProgress,
  ServiceStatus.PendingReview
];

export async function listServices(
  filter: { status?: string; driverId?: string; q?: string; active?: boolean } = {},
  page?: CursorPage
): Promise<unknown[] | { items: unknown[]; nextCursor: string | null; hasMore: boolean }> {
  const search = filter.q
    ? (() => {
        const pattern = new RegExp(filter.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        return { $or: [{ reference: pattern }, { title: pattern }, { notesPlain: pattern }, { notes: pattern }, { 'customerSnapshot.name': pattern }, { 'typeSnapshot.name': pattern }] };
      })()
    : undefined;
  const query = combineFilters(
    cursorFilter(page?.cursor),
    filter.status ? { status: filter.status } : undefined,
    filter.driverId ? { currentDriverId: filter.driverId } : undefined,
    filter.active ? { status: { $in: ACTIVE_DRIVER_STATUSES } } : undefined,
    search
  );
  const limit = page?.paginated ? page.limit : 100;
  const rows = await ServiceJob.find(query).sort({ createdAt: -1, _id: -1 }).limit(page?.paginated ? limit + 1 : limit);
  if (!page?.paginated) return rows.map(publicService);
  const paged = pageResult(rows, limit);
  return { items: paged.items.map(publicService), nextCursor: paged.nextCursor, hasMore: paged.hasMore };
}

export async function getService(id: string): Promise<unknown> {
  const service = await ServiceJob.findById(id);
  if (!service) throw AppError.notFound();
  const events = await ServiceEvent.find({ serviceId: service._id }).sort({ at: 1 });
  const payments = await Payment.find({ serviceId: service._id });
  const assignments = await ServiceAssignment.find({ serviceId: service._id }).sort({ offeredAt: 1 });
  const vehicle = service.customerVehicleId ? await CustomerVehicle.findById(service.customerVehicleId) : null;
  const driver = service.currentDriverId ? await DriverProfile.findById(service.currentDriverId) : null;
  const employee = driver ? await Employee.findById(driver.employeeId) : null;
  return {
    ...publicService(service),
    vehicle: vehicle ? { id: String(vehicle._id), plate: vehicle.plate, make: vehicle.make ?? null, model: vehicle.model ?? null } : null,
    driver: driver ? { id: String(driver._id), name: employee?.name ?? null, photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null } : null,
    assignments: assignments.map(assignment => ({
      id: String(assignment._id),
      driverId: String(assignment.driverId),
      state: assignment.state,
      offeredAt: assignment.offeredAt,
      expiresAt: assignment.expiresAt,
      respondedAt: assignment.respondedAt ?? null,
      rejectReason: assignment.rejectReason ?? null
    })),
    events: events.map(event => ({ type: event.type, fromStatus: event.fromStatus, toStatus: event.toStatus, at: event.at })),
    payments: payments.map(payment => ({ id: String(payment._id), amountMinor: payment.amountMinor, method: payment.method, stage: payment.stage, status: payment.status })),
    intakeAttachments: await intakeAttachmentMeta(service.intakeAttachmentIds),
    completionAttachments: await intakeAttachmentMeta(service.photoAttachmentIds)
  };
}

export async function moveStatus(session: ClientSession, id: string, to: string, version: number, who: string, extra?: Record<string, unknown>): Promise<unknown> {
  const current = await ServiceJob.findById(id).session(session);
  if (!current) throw AppError.notFound();
  if (!canTransition(current.status, to)) throw new AppError('INVALID_TRANSITION', `Cannot move from ${current.status} to ${to}`);
  if (current.version !== version) throw new AppError('STALE_VERSION', 'The service was updated by someone else');
  const updated = await ServiceJob.findOneAndUpdate({ _id: current._id, version, status: current.status }, { $set: { status: to, ...extra }, $inc: { version: 1 } }, { session, new: true });
  if (!updated) throw new AppError('CONFLICT', 'The service changed while it was being updated');
  await ServiceEvent.create([{ serviceId: current._id, type: 'status', fromStatus: current.status, toStatus: to, actorId: who, at: new Date(), payload: extra ?? null }] as any, { session, ordered: true });
  await writeAudit(session, { action: 'service.status', entityType: 'service', entityId: id, before: { status: current.status }, after: { status: to } });
  return publicService(updated);
}

export async function submitService(id: string, version: number, session?: ClientSession): Promise<unknown> {
  const current = session ? await ServiceJob.findById(id).session(session) : await ServiceJob.findById(id);
  if (!current) throw AppError.notFound();
  if (isDispatchService(current)) {
    if (!current.title?.trim()) throw new AppError('VALIDATION', 'Service title is required');
    if (!hasValidCoordinates(current.location)) throw new AppError('VALIDATION', 'Service location coordinates are required');
    const pricing = current.pricingSnapshot as { source?: string; priceEntered?: boolean };
    if (pricing.source === 'agreed' && pricing.priceEntered !== true) throw new AppError('VALIDATION', 'Agreed price is required');
  }
  return runInSession(session, tx => moveStatus(tx, id, ServiceStatus.PendingAssignment, version, actorId()));
}

export async function cancelService(id: string, version: number, reason: string): Promise<unknown> {
  return withTransaction(async session => {
    const current = await ServiceJob.findById(id).session(session);
    if (!current) throw AppError.notFound();
    const moved = await moveStatus(session, id, ServiceStatus.Cancelled, version, actorId(), { cancelReason: reason, currentAssignmentId: null, currentDriverId: null });
    if (current.currentAssignmentId) {
      const assignment = await ServiceAssignment.findOneAndUpdate(
        { _id: current.currentAssignmentId, state: { $in: [AssignmentState.Offered, AssignmentState.Accepted] } },
        { $set: { state: AssignmentState.Cancelled, respondedAt: new Date(), closeReason: 'cancelled' } },
        { session, new: true }
      );
      if (assignment) {
        await closeOfferAlert(session, assignment._id as Types.ObjectId, 'cancelled');
        await publishDriverLoss(session, assignment, 'cancelled', current.reference, actorId());
        await DriverProfile.updateOne({ _id: assignment.driverId, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
        await recomputeDriverTracking(session, assignment.driverId);
      }
    } else if (current.currentDriverId) {
      await DriverProfile.updateOne({ _id: current.currentDriverId, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
      await recomputeDriverTracking(session, current.currentDriverId);
    }
    return moved;
  });
}

function equipmentTagsFrom(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  return ((snapshot as { requirements?: { equipmentTags?: string[] } }).requirements?.equipmentTags) ?? [];
}

function shiftCivilDate(civil: string, days: number): string {
  const [year, month, day] = civil.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

async function assignmentLoad(driverIds: Types.ObjectId[]): Promise<Map<string, { assignedToday: number; assignmentsInWindow: number }>> {
  const counts = new Map(driverIds.map(id => [String(id), { assignedToday: 0, assignmentsInWindow: 0 }]));
  if (!driverIds.length) return counts;
  const timeZone = await companyTimezone();
  const todayCivil = civilDateInZone(new Date(), timeZone);
  const windowStart = shiftCivilDate(todayCivil, -6);
  const since = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  const rows = await ServiceAssignment.find({
    driverId: { $in: driverIds },
    offeredAt: { $gte: since },
    state: { $ne: AssignmentState.Cancelled }
  }).select('driverId offeredAt');
  for (const row of rows) {
    const civil = civilDateInZone(row.offeredAt, timeZone);
    const current = counts.get(String(row.driverId));
    if (!current) continue;
    if (civil === todayCivil) current.assignedToday += 1;
    if (civil >= windowStart && civil <= todayCivil) current.assignmentsInWindow += 1;
  }
  return counts;
}

async function rankForDispatch(input: { origin?: number[]; needed: string[] }): Promise<unknown[]> {
  const rules = await companyPolicies();
  const profiles = await DriverProfile.find({ dispatchable: true }).limit(100);
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) }, employmentStatus: 'active' });
  const active = new Set(employees.map(employee => String(employee._id)));
  const sessions = await AttendanceSession.find({ employeeId: { $in: employees.map(employee => employee._id) }, open: true });
  const checkedIn = new Set(sessions.map(session => String(session.employeeId)));
  const live = await DriverLiveState.find({ driverId: { $in: profiles.map(profile => profile._id) } });
  const liveBy = new Map(live.map(row => [String(row.driverId), row]));
  const loads = await assignmentLoad(profiles.map(profile => profile._id as Types.ObjectId));
  const now = Date.now();
  const origin = input.origin && input.origin.length === 2 ? input.origin : undefined;
  const eligibility = new Map<string, string | null>();
  for (const profile of profiles) eligibility.set(String(profile._id), await dispatchEligibility(String(profile.employeeId)));
  const candidates = profiles.map(profile => {
    let hardReason: string | undefined;
    if (!active.has(String(profile.employeeId))) hardReason = 'Employment is not active';
    else if (eligibility.get(String(profile._id))) hardReason = eligibility.get(String(profile._id)) ?? undefined;
    else if (profile.liveServiceCount >= profile.maxLiveServices) hardReason = 'At the live service limit';
    const missing = input.needed.filter(tag => !profile.capabilityTags.includes(tag));
    if (!hardReason && missing.length) hardReason = `Missing equipment: ${missing.join(', ')}`;
    const state = liveBy.get(String(profile._id));
    const point = state?.location?.coordinates;
    const recorded = state?.location?.recordedAt ? new Date(state.location.recordedAt).getTime() : null;
    const locationFresh = recorded != null && (now - recorded) / 1000 <= rules.freshnessSeconds;
    const hasPoints = Boolean(origin && point && point.length === 2);
    const distanceUnknown = !hasPoints || !locationFresh;
    const distanceKm = hasPoints && locationFresh ? haversineKm({ lng: origin![0]!, lat: origin![1]! }, { lng: point![0]!, lat: point![1]! }) : 0;
    const load = loads.get(String(profile._id)) ?? { assignedToday: 0, assignmentsInWindow: 0 };
    const employee = employees.find(item => String(item._id) === String(profile.employeeId));
    return {
      id: String(profile._id),
      name: employee?.name,
      photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null,
      hardOk: !hardReason,
      hardReason,
      distanceKm,
      distanceUnknown,
      assignedToday: load.assignedToday,
      assignmentsInWindow: load.assignmentsInWindow,
      minutesSinceAssigned: profile.lastAssignedAt ? (now - profile.lastAssignedAt.getTime()) / 60000 : 10000,
      liveServices: profile.liveServiceCount,
      checkedIn: checkedIn.has(String(profile.employeeId)),
      locationFresh
    };
  });
  const ranked = rankDrivers(candidates);
  const readiness = await readinessForDrivers(profiles.map(profile => profile._id as Types.ObjectId));
  return ranked.map(row => {
    const extra = candidates.find(candidate => candidate.id === row.id);
    return {
      id: row.id,
      name: extra?.name,
      photoAttachmentId: extra?.photoAttachmentId ?? null,
      eligible: row.eligible,
      excludedReason: row.eligible ? undefined : extra?.hardReason ?? row.excludedReason,
      explanation: row.explanation,
      distanceKm: extra?.distanceUnknown ? null : extra?.distanceKm ?? null,
      distanceUnknown: extra?.distanceUnknown ?? true,
      checkedIn: extra?.checkedIn ?? false,
      liveServiceCount: extra?.liveServices ?? 0,
      assignedToday: extra?.assignedToday ?? 0,
      assignmentsInWindow: extra?.assignmentsInWindow ?? 0,
      locationFresh: extra?.locationFresh ?? false,
      alert: readiness.get(row.id) ?? null,
      alertBlocked: rules.driverAlertPolicy === 'block' && readiness.get(row.id)?.state === 'unavailable',
      score: row.eligible ? row.score : null
    };
  });
}

export async function recommendDrivers(serviceId: string): Promise<unknown> {
  const service = await ServiceJob.findById(serviceId);
  if (!service) throw AppError.notFound();
  const origin = (service.location as { coordinates?: number[] } | null)?.coordinates;
  return rankForDispatch({ origin, needed: equipmentTagsFrom(service.typeSnapshot) });
}

export async function assignDriver(who: string, serviceId: string, driverId: string, version: number, overrideReason?: string, session?: ClientSession, canOverrideAlerts = false): Promise<unknown> {
  const rules = await companyPolicies();
  return runInSession(session, async session => {
    const service = await ServiceJob.findById(serviceId).session(session);
    if (!service) throw AppError.notFound();
    if (service.status !== ServiceStatus.PendingAssignment) {
      const existing = await recoverExistingAssignment(serviceId);
      if (existing) return existing;
      throw new AppError('INVALID_TRANSITION', 'Only a service waiting for assignment can be assigned');
    }
    if (service.version !== version) {
      const existing = await recoverExistingAssignment(serviceId);
      if (existing) return existing;
      throw new AppError('STALE_VERSION', 'The service was updated by someone else');
    }
    return createOffer(session, who, service, driverId, version, rules, overrideReason, canOverrideAlerts);
  });
}

/** Offer a service that is waiting for assignment to one driver. Shared by assign and reassign. */
async function createOffer(
  session: ClientSession,
  who: string,
  service: { _id: unknown; reference: string; typeSnapshot?: unknown },
  driverId: string,
  version: number,
  rules: Pick<CompanyPolicies, 'offerTimeoutMinutes' | 'driverAlertPolicy'>,
  overrideReason?: string,
  canOverrideAlerts = false
): Promise<{ id: string; serviceId: string; status: string; expiresAt: Date }> {
  const serviceId = String(service._id);
  const driver = await DriverProfile.findById(driverId).session(session);
  if (!driver?.dispatchable) throw new AppError('BUSINESS_RULE', 'That driver cannot be dispatched');
  const employee = await Employee.findById(driver.employeeId).session(session);
  if (!employee || employee.employmentStatus !== 'active') throw new AppError('BUSINESS_RULE', 'That driver is not an active employee');
  const blocked = await dispatchEligibility(String(driver.employeeId));
  if (blocked) throw new AppError('BUSINESS_RULE', blocked === 'Not checked in' ? 'The driver is not checked in' : blocked);
  const needed = equipmentTagsFrom(service.typeSnapshot);
  const missing = needed.filter(tag => !driver.capabilityTags.includes(tag));
  if (missing.length) throw new AppError('BUSINESS_RULE', `Missing equipment: ${missing.join(', ')}`);
  const overrode = await assertDriverAlertable(session, driver._id as Types.ObjectId, rules.driverAlertPolicy, overrideReason, canOverrideAlerts);
  const claimed = await DriverProfile.findOneAndUpdate(
    { _id: driver._id, dispatchable: true, liveServiceCount: { $lt: driver.maxLiveServices } },
    { $inc: { liveServiceCount: 1 }, $set: { lastAssignedAt: new Date() } },
    { session, new: true }
  );
  if (!claimed) throw new AppError('CONFLICT', 'That driver was just assigned to another service');
  const offeredAt = new Date();
  const expiresAt = new Date(offeredAt.getTime() + rules.offerTimeoutMinutes * 60 * 1000);
  const created = await ServiceAssignment.create(
    [{ serviceId: service._id, driverId: driver._id, role: 'primary', state: AssignmentState.Offered, offeredAt, expiresAt, overrideReason: overrideReason ?? null, assignedBy: who }] as any,
    { session, ordered: true }
  );
  const assignment = created[0] as { _id: Types.ObjectId };
  const moved = await ServiceJob.findOneAndUpdate(
    { _id: service._id, version, status: ServiceStatus.PendingAssignment },
    { $set: { status: ServiceStatus.Assigned, currentAssignmentId: assignment._id, currentDriverId: driver._id }, $inc: { version: 1 } },
    { session }
  );
  if (!moved) throw new AppError('CONFLICT', 'The service was assigned by someone else');
  await enqueueJob({ type: 'dispatch.offer_timeout', companyId: companyId(), payload: { assignmentId: String(assignment._id) }, runAt: expiresAt, dedupKey: `offer:${String(assignment._id)}` }, session);
  await openOfferAlert(session, {
    assignmentId: assignment._id,
    serviceId: service._id as Types.ObjectId,
    driverId: driver._id as Types.ObjectId,
    userId: employee.userId ? String(employee.userId) : null,
    reference: service.reference,
    offeredAt,
    expiresAt
  });
  await writeAudit(session, { action: 'service.assign', entityType: 'service', entityId: serviceId, after: { driverId, ...(overrideReason ? { overrideReason } : {}), ...(overrode ? { alertPolicyOverridden: true } : {}) } });
  return { id: String(assignment._id), serviceId, status: ServiceStatus.Assigned, expiresAt };
}

/**
 * Move a service to another driver before travel starts. The previous offer or acceptance
 * ends and the new offer is created in one transaction, so there is never a moment with two
 * live offers, and a refused new driver leaves the previous assignment untouched.
 */
export async function reassignService(who: string, serviceId: string, driverId: string, version: number, reason: string, session?: ClientSession, overrideReason?: string, canOverrideAlerts = false): Promise<unknown> {
  const rules = await companyPolicies();
  return runInSession(session, async session => {
    const service = await ServiceJob.findById(serviceId).session(session);
    if (!service) throw AppError.notFound();
    if (service.version !== version) throw new AppError('STALE_VERSION', 'The service was updated by someone else');
    if (![ServiceStatus.Assigned, ServiceStatus.Accepted].includes(service.status as never) || !service.currentAssignmentId) {
      throw new AppError('INVALID_TRANSITION', 'A service can be reassigned only before the driver starts travelling');
    }
    if (String(service.currentDriverId) === driverId) throw new AppError('BUSINESS_RULE', 'The service is already with that driver');
    const now = new Date();
    const previous = await ServiceAssignment.findOneAndUpdate(
      { _id: service.currentAssignmentId, serviceId: service._id, state: { $in: [AssignmentState.Offered, AssignmentState.Accepted] } },
      { $set: { state: AssignmentState.Cancelled, closeReason: 'reassigned' } },
      { session, new: false }
    );
    if (!previous) throw new AppError('CONFLICT', 'The assignment changed while it was being moved');
    if (!previous.respondedAt) await ServiceAssignment.updateOne({ _id: previous._id }, { $set: { respondedAt: now } }, { session });
    await DriverProfile.updateOne({ _id: previous.driverId, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
    const freed = await ServiceJob.findOneAndUpdate(
      { _id: service._id, version, currentAssignmentId: previous._id },
      { $set: { status: ServiceStatus.PendingAssignment, currentAssignmentId: null, currentDriverId: null }, $inc: { version: 1 } },
      { session, new: true }
    );
    if (!freed) throw new AppError('CONFLICT', 'The service changed while it was being moved');
    await ServiceEvent.create(
      [{ serviceId: service._id, type: 'reassigned', fromStatus: service.status, toStatus: ServiceStatus.PendingAssignment, actorId: who, at: now, payload: { reason, fromDriverId: String(previous.driverId), toDriverId: driverId } }] as any,
      { session, ordered: true }
    );
    await recomputeDriverTracking(session, previous.driverId);
    await closeOfferAlert(session, previous._id as Types.ObjectId, 'reassigned');
    await publishDriverLoss(session, previous, 'reassigned', service.reference, who);
    await writeAudit(session, { action: 'service.reassign', entityType: 'service', entityId: serviceId, before: { driverId: String(previous.driverId), assignmentState: previous.state }, after: { driverId, reason } });
    return createOffer(session, who, freed, driverId, freed.version, rules, overrideReason, canOverrideAlerts);
  });
}

export async function driverForUser(userId: string) {
  const user = await User.findById(userId);
  if (!user?.employeeId) throw AppError.notFound('No driver profile is linked to this login');
  const profile = await DriverProfile.findOne({ employeeId: user.employeeId });
  if (!profile) throw AppError.notFound('No driver profile is linked to this login');
  return profile;
}

async function driverName(session: ClientSession, driverId: Types.ObjectId): Promise<string> {
  const profile = await DriverProfile.findById(driverId).select('employeeId').session(session);
  const employee = profile ? await Employee.findById(profile.employeeId).select('name').session(session) : null;
  return employee?.name ?? 'the driver';
}

function closedOffer(assignment: Pick<AssignmentDoc, 'state' | 'closeReason' | 'expiresAt'>): AppError {
  const expired = assignment.state === AssignmentState.Expired || assignment.state === AssignmentState.Offered;
  const message = expired
    ? 'This offer has expired'
    : assignment.closeReason === 'reassigned'
      ? 'This service was given to another driver'
      : assignment.closeReason === 'cancelled'
        ? 'This service was cancelled'
        : 'This offer is no longer open';
  return new AppError('INVALID_TRANSITION', message, { details: { state: expired ? AssignmentState.Expired : assignment.state, closeReason: assignment.closeReason ?? null } });
}

export interface OfferAnswer {
  decision: 'accepted' | 'rejected';
  reason?: string;
  /** Registered phone that answered, so it is not sent a stop message for its own answer. */
  deviceId?: string | null;
}

export async function respondToAssignment(userId: string, assignmentId: string, answer: OfferAnswer): Promise<unknown> {
  const { decision } = answer;
  const reason = answer.reason?.trim();
  if (decision === 'rejected' && !reason) throw new AppError('VALIDATION', 'A rejection reason is required');
  const profile = await driverForUser(userId);
  const result = await withTransaction(async session => {
    const assignment = await ServiceAssignment.findById(assignmentId).session(session);
    if (!assignment || String(assignment.driverId) !== String(profile._id)) throw AppError.notFound();
    const next = decision === 'accepted' ? AssignmentState.Accepted : AssignmentState.Rejected;
    // The first answer was saved but its response was lost. Repeating it is not an error.
    if (assignment.state === next) return { id: assignmentId, serviceId: String(assignment.serviceId), state: next };
    if (assignment.state !== AssignmentState.Offered) throw closedOffer(assignment);
    const now = new Date();
    if (assignment.expiresAt <= now) {
      // Returned, not thrown: an error here would roll the expiry back.
      await releaseOffer(session, assignment._id as Types.ObjectId, AssignmentState.Expired, 'expired');
      return null;
    }
    if (decision === 'accepted') {
      const blocked = await dispatchEligibility(String(profile.employeeId));
      if (blocked) throw new AppError('BUSINESS_RULE', blocked);
    }
    const updated = await ServiceAssignment.findOneAndUpdate(
      { _id: assignment._id, state: AssignmentState.Offered, expiresAt: { $gt: now } },
      { $set: { state: next, respondedAt: now, rejectReason: reason ?? null } },
      { session }
    );
    if (!updated) throw new AppError('CONFLICT', 'This offer was already answered');
    const service = await ServiceJob.findById(assignment.serviceId).session(session);
    if (!service) throw AppError.notFound();
    if (decision === 'accepted') {
      if (!canTransition(service.status, ServiceStatus.Accepted)) throw new AppError('INVALID_TRANSITION', 'This service cannot be accepted');
      const moved = await ServiceJob.findOneAndUpdate(
        { _id: assignment.serviceId, status: ServiceStatus.Assigned, currentAssignmentId: assignment._id },
        { $set: { status: ServiceStatus.Accepted }, $inc: { version: 1 } },
        { session }
      );
      if (!moved) throw new AppError('CONFLICT', 'The service changed while the offer was being accepted');
      await recomputeDriverTracking(session, profile._id as Types.ObjectId);
    } else {
      await freeAfterOffer(session, assignment, service.status, userId, 'offer_rejected', { reason });
    }
    await closeOfferAlert(session, assignment._id as Types.ObjectId, decision, answer.deviceId ?? null);
    await publishOfferOutcome(session, assignment, decision, { reference: service.reference, driverName: await driverName(session, assignment.driverId), reason, actorId: userId });
    return { id: assignmentId, serviceId: String(assignment.serviceId), state: next };
  });
  if (!result) throw closedOffer({ state: AssignmentState.Expired, closeReason: 'expired', expiresAt: new Date() });
  return result;
}

/** Return a service to the queue after its offer ended, and free the driver's capacity. */
async function freeAfterOffer(session: ClientSession, assignment: AssignmentDoc & { _id: unknown }, fromStatus: string, actor: string, eventType: string, payload?: Record<string, unknown>): Promise<void> {
  await DriverProfile.updateOne({ _id: assignment.driverId, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
  const freed = await ServiceJob.updateOne(
    { _id: assignment.serviceId, currentAssignmentId: assignment._id },
    { $set: { status: ServiceStatus.PendingAssignment, currentAssignmentId: null, currentDriverId: null }, $inc: { version: 1 } },
    { session }
  );
  if (!freed.modifiedCount) return;
  await ServiceEvent.create(
    [{ serviceId: assignment.serviceId, type: eventType, fromStatus, toStatus: ServiceStatus.PendingAssignment, actorId: actor, at: new Date(), payload: { driverId: String(assignment.driverId), ...payload } }] as any,
    { session, ordered: true }
  );
}

/** End an open offer that the driver did not answer. Does nothing when it is already settled. */
export async function releaseOffer(session: ClientSession, assignmentId: Types.ObjectId, state: string, reason: OfferCloseReason): Promise<boolean> {
  const assignment = await ServiceAssignment.findOneAndUpdate(
    { _id: assignmentId, state: AssignmentState.Offered },
    { $set: { state, respondedAt: new Date(), closeReason: reason } },
    { session, new: true }
  );
  if (!assignment) return false;
  const actor = actorId();
  await freeAfterOffer(session, assignment, ServiceStatus.Assigned, actor === 'user' ? 'system' : actor, `offer_${reason}`);
  await closeOfferAlert(session, assignmentId, reason);
  const service = await ServiceJob.findById(assignment.serviceId).select('reference').session(session);
  if (service && (reason === 'expired' || reason === 'driver_unavailable')) {
    await publishOfferOutcome(session, assignment, reason, { reference: service.reference, driverName: await driverName(session, assignment.driverId), actorId: reason === 'expired' ? null : actor });
  }
  return true;
}

export async function expireOffer(assignmentId: string): Promise<boolean> {
  return withTransaction(async session => {
    const due = await ServiceAssignment.exists({ _id: assignmentId, state: AssignmentState.Offered, expiresAt: { $lte: new Date() } }).session(session);
    return due ? releaseOffer(session, new Types.ObjectId(assignmentId), AssignmentState.Expired, 'expired') : false;
  });
}

/** A disabled account can no longer answer, so its open offers go back to the queue at once. */
export async function withdrawOffersForEmployee(session: ClientSession, employeeId: Types.ObjectId | string | null | undefined): Promise<number> {
  if (!employeeId) return 0;
  const profile = await DriverProfile.findOne({ employeeId }).select('_id').session(session);
  if (!profile) return 0;
  const open = await ServiceAssignment.find({ driverId: profile._id, state: AssignmentState.Offered }).select('_id').session(session);
  for (const row of open) await releaseOffer(session, row._id as Types.ObjectId, AssignmentState.Cancelled, 'driver_unavailable');
  return open.length;
}

/** What a driver may see before accepting: enough to decide, without customer contact details. */
export async function getDriverOffer(userId: string, assignmentId: string): Promise<unknown> {
  const profile = await driverForUser(userId);
  const assignment = await ServiceAssignment.findOne({ _id: assignmentId, driverId: profile._id });
  if (!assignment) throw AppError.notFound();
  const service = await ServiceJob.findById(assignment.serviceId);
  if (!service) throw AppError.notFound();
  const vehicle = service.customerVehicleId ? await CustomerVehicle.findById(service.customerVehicleId) : null;
  const now = new Date();
  const open = assignment.state === AssignmentState.Offered && assignment.expiresAt > now;
  const lapsed = assignment.state === AssignmentState.Offered && !open;
  const summary = hideContact(publicService(service));
  return {
    id: assignmentId,
    serviceId: String(service._id),
    state: lapsed ? AssignmentState.Expired : assignment.state,
    closeReason: lapsed ? 'expired' : (assignment.closeReason ?? null),
    open,
    offeredAt: assignment.offeredAt,
    expiresAt: assignment.expiresAt,
    serverTime: now,
    service: {
      reference: summary.reference,
      title: summary.title,
      type: summary.type && typeof summary.type === 'object' ? ((summary.type as { name?: string }).name ?? null) : null,
      location: summary.location,
      destination: summary.destination,
      distanceKm: summary.distanceKm,
      vehicle: vehicle ? { make: vehicle.make ?? null, model: vehicle.model ?? null } : null
    }
  };
}

/** Customer name and phone stay hidden from the driver until the offer is accepted. */
export function hideContact<T extends { status: string }>(service: T): T {
  return service.status === ServiceStatus.Assigned ? { ...service, customer: null, contactPhone: null } : service;
}

const DRIVER_ADVANCE: Record<string, string> = {
  [ServiceStatus.Accepted]: ServiceStatus.EnRoute,
  [ServiceStatus.EnRoute]: ServiceStatus.Arrived,
  [ServiceStatus.Arrived]: ServiceStatus.InProgress
};

export async function driverAdvance(userId: string, serviceId: string, to: string, version: number): Promise<unknown> {
  const profile = await driverForUser(userId);
  const service = await ServiceJob.findById(serviceId);
  if (!service || String(service.currentDriverId) !== String(profile._id)) throw AppError.notFound();
  if (DRIVER_ADVANCE[service.status] !== to) throw new AppError('INVALID_TRANSITION', 'Drivers can only move to the next execution step');
  return withTransaction(async session => {
    const moved = await moveStatus(session, serviceId, to, version, userId);
    await recomputeDriverTracking(session, profile._id as Types.ObjectId);
    return moved;
  });
}

export async function recordPayment(
  session: ClientSession,
  input: { serviceId: string; amountMinor: number; method: string; receiverType: 'driver' | 'company'; receiverId: string; sourceKey?: string; actorId: string; confirmDuplicate?: boolean }
): Promise<{ id: string; number: string; stage: string }> {
  if (input.amountMinor <= 0) throw new AppError('VALIDATION', 'A payment must be greater than zero');
  const service = await ServiceJob.findById(input.serviceId).session(session);
  if (!service) throw AppError.notFound();
  const rules = await companyPolicies();
  const similar = await Payment.findOne({
    serviceId: service._id,
    amountMinor: input.amountMinor,
    method: input.method,
    status: 'posted',
    occurredAt: { $gte: new Date(Date.now() - rules.duplicatePaymentWindowMinutes * 60 * 1000) }
  }).session(session);
  if (similar && !input.confirmDuplicate) throw new AppError('POSSIBLE_DUPLICATE_PAYMENT', 'A matching payment was recorded recently. Confirm to record it again.');
  const net = (service.pricingSnapshot as { netMinor: number }).netMinor;
  if (input.amountMinor > net - service.appliedMinor - service.depositMinor) throw new AppError('OVERPAYMENT', 'The payment is more than the amount still outstanding');
  const stage = service.revenueRecognisedAt ? 'receivable' : 'deposit';
  const number = formatReference('PAY', await nextSeq(companyId(), 'payment'));
  let created;
  try {
    created = await Payment.create(
      [{ number, serviceId: service._id, customerId: service.customerId, kind: 'receipt', amountMinor: input.amountMinor, method: input.method, receiverType: input.receiverType, receiverId: input.receiverId, stage, sourceKey: input.sourceKey ?? null, status: 'posted', occurredAt: new Date() }] as any,
      { session, ordered: true }
    );
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'This payment was already recorded');
    throw err;
  }
  const payment = created[0] as { _id: Types.ObjectId };
  const journal = await postJournal(session, {
    postingKey: `payment:${String(payment._id)}:receipt`,
    date: await today(),
    module: 'payments',
    sourceType: 'payment',
    sourceId: String(payment._id),
    description: `Receipt ${number}`,
    postedBy: input.actorId,
    lines: [
      { accountCode: input.receiverType === 'driver' ? ACCOUNT.driverClearing : input.receiverId || ACCOUNT.cash, direction: 'debit', amountMinor: input.amountMinor, partyType: input.receiverType === 'driver' ? 'driver' : null, partyId: input.receiverType === 'driver' ? input.receiverId : null, serviceId: input.serviceId },
      { accountCode: stage === 'deposit' ? ACCOUNT.deposits : ACCOUNT.receivable, direction: 'credit', amountMinor: input.amountMinor, serviceId: input.serviceId }
    ]
  });
  await Payment.updateOne({ _id: payment._id }, { $set: { journalId: journal.id } }, { session });
  await ServiceJob.updateOne({ _id: service._id }, { $inc: stage === 'deposit' ? { depositMinor: input.amountMinor } : { appliedMinor: input.amountMinor } }, { session });
  if (input.receiverType === 'driver') {
    await DriverOpenItem.create([{ driverId: input.receiverId, kind: 'collection', direction: 'driver_owes', sourceType: 'payment', sourceId: String(payment._id), serviceId: service._id, amountMinor: input.amountMinor, settledMinor: 0, reservedMinor: 0, status: 'open', date: await today() }] as any, { session, ordered: true });
  }
  await writeAudit(session, { action: 'payment.record', entityType: 'payment', entityId: String(payment._id), after: { amountMinor: input.amountMinor, stage } });
  return { id: String(payment._id), number, stage };
}

export async function postPayment(who: string, input: { serviceId: string; amountMinor: number; method: string; receiverType: 'driver' | 'company'; receiverId?: string; sourceKey?: string; confirmDuplicate?: boolean }): Promise<unknown> {
  return withTransaction(session => recordPayment(session, { ...input, receiverId: input.receiverId ?? ACCOUNT.cash, actorId: who }));
}

export async function recognise(session: ClientSession, serviceId: string, who: string): Promise<void> {
  const service = await ServiceJob.findById(serviceId).session(session);
  if (!service || service.revenueRecognisedAt) return;
  const net = (service.pricingSnapshot as { netMinor: number }).netMinor;
  const seq = service.recognitionSeq;
  if (net > 0) {
    await postJournal(session, {
      postingKey: `service:${serviceId}:revenue:${seq}`,
      date: await today(),
      module: 'services',
      sourceType: 'service',
      sourceId: serviceId,
      description: `Revenue ${service.reference}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.receivable, direction: 'debit', amountMinor: net, serviceId },
        { accountCode: ACCOUNT.revenue, direction: 'credit', amountMinor: net, serviceId }
      ]
    });
  }
  if (service.depositMinor > 0) {
    await postJournal(session, {
      postingKey: `service:${serviceId}:apply-deposits:${seq}`,
      date: await today(),
      module: 'services',
      sourceType: 'service',
      sourceId: serviceId,
      description: `Apply deposits ${service.reference}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.deposits, direction: 'debit', amountMinor: service.depositMinor, serviceId },
        { accountCode: ACCOUNT.receivable, direction: 'credit', amountMinor: service.depositMinor, serviceId }
      ]
    });
  }
  if (service.currentDriverId) {
    const driver = await DriverProfile.findById(service.currentDriverId).session(session);
    const agreement = driver ? await CompensationAgreement.findOne({ employeeId: driver.employeeId, effectiveFrom: { $lte: new Date() } }).sort({ effectiveFrom: -1 }).session(session) : null;
    const amount = agreement ? commissionMinor(agreement.type, net, agreement.basisPoints, agreement.fixedMinor) : 0;
    if (amount > 0 && agreement) {
      await postJournal(session, {
        postingKey: `commission:${serviceId}:${String(service.currentDriverId)}:${seq}`,
        date: await today(),
        module: 'services',
        sourceType: 'commission',
        sourceId: serviceId,
        description: `Commission ${service.reference}`,
        postedBy: who,
        lines: [
          { accountCode: ACCOUNT.commissionExpense, direction: 'debit', amountMinor: amount, serviceId },
          { accountCode: ACCOUNT.commissionPayable, direction: 'credit', amountMinor: amount, partyType: 'driver', partyId: String(service.currentDriverId), serviceId }
        ]
      });
      const entry = await CommissionEntry.create([{ serviceId, driverId: service.currentDriverId, agreementId: agreement._id, termsSnapshot: { type: agreement.type, basisPoints: agreement.basisPoints, fixedMinor: agreement.fixedMinor }, baseMinor: net, amountMinor: amount, recognitionSeq: seq, status: 'accrued' }] as any, { session, ordered: true });
      await DriverOpenItem.create([{ driverId: service.currentDriverId, kind: 'commission', direction: 'company_owes', sourceType: 'commission', sourceId: String((entry[0] as { _id: unknown })._id), serviceId, amountMinor: amount, settledMinor: 0, reservedMinor: 0, status: 'open', date: await today() }] as any, { session, ordered: true });
    }
  }
  const applied = service.appliedMinor + service.depositMinor;
  await ServiceJob.updateOne(
    { _id: service._id },
    { $set: { revenueRecognisedAt: new Date(), recognisedMinor: net, appliedMinor: applied, depositMinor: 0, paymentStatus: applied <= 0 ? PaymentStatus.Unpaid : applied >= net ? PaymentStatus.Paid : PaymentStatus.PartiallyPaid } },
    { session }
  );
}

export async function verifyService(who: string, serviceId: string, version: number): Promise<unknown> {
  return withTransaction(async session => {
    const service = await ServiceJob.findById(serviceId).session(session);
    if (!service || service.status !== ServiceStatus.PendingReview) throw new AppError('INVALID_TRANSITION', 'Only a service awaiting review can be verified');
    const moved = await moveStatus(session, serviceId, ServiceStatus.Completed, version, who, { verifiedAt: new Date() });
    await recognise(session, serviceId, who);
    const recipients = [...(await serviceAssigner(session, serviceId)), ...(service.currentDriverId ? await driverUserId(session, service.currentDriverId) : [])];
    await publishNotification(session, {
      type: 'service.verified',
      dedupKey: `service:${serviceId}:verified`,
      userIds: recipients,
      actorId: who,
      title: 'Service verified',
      body: `${service.reference} was verified.`,
      destination: serviceDestination(serviceId)
    });
    return moved;
  });
}

export async function recordTip(session: ClientSession, input: { serviceId: string; driverId: string; amountMinor: number; custody: string; sourceKey?: string; actorId: string }): Promise<{ id: string }> {
  const status = input.custody === TipCustody.CompanyHeld ? TipStatus.Payable : TipStatus.Retained;
  const created = await Tip.create([{ serviceId: input.serviceId, driverId: input.driverId, amountMinor: input.amountMinor, custody: input.custody, status, sourceKey: input.sourceKey ?? null }] as any, { session, ordered: true });
  const tip = created[0] as { _id: Types.ObjectId };
  if (status === TipStatus.Payable) {
    await postJournal(session, {
      postingKey: `tip:${String(tip._id)}:received`,
      date: await today(),
      module: 'tips',
      sourceType: 'tip',
      sourceId: String(tip._id),
      description: 'Tip held for driver',
      postedBy: input.actorId,
      lines: [
        { accountCode: ACCOUNT.cash, direction: 'debit', amountMinor: input.amountMinor, serviceId: input.serviceId },
        { accountCode: ACCOUNT.tipsPayable, direction: 'credit', amountMinor: input.amountMinor, partyType: 'driver', partyId: input.driverId, serviceId: input.serviceId }
      ]
    });
    await DriverOpenItem.create([{ driverId: input.driverId, kind: 'tip_payable', direction: 'company_owes', sourceType: 'tip', sourceId: String(tip._id), serviceId: input.serviceId, amountMinor: input.amountMinor, settledMinor: 0, reservedMinor: 0, status: 'open', date: await today() }] as any, { session, ordered: true });
  }
  return { id: String(tip._id) };
}

export async function completeService(
  userId: string,
  input: {
    serviceId: string;
    version: number;
    payments?: { sourceKey: string; amountMinor: number; method: string; receiverType: 'driver' | 'company'; receiverId?: string }[];
    tips?: { sourceKey: string; amountMinor: number; custody?: string }[];
    photoAttachmentIds?: string[];
  }
): Promise<unknown> {
  const profile = await driverForUser(userId);
  const rules = await companyPolicies();
  return withTransaction(async session => {
    const service = await ServiceJob.findById(input.serviceId).session(session);
    if (!service || String(service.currentDriverId) !== String(profile._id)) throw AppError.notFound();
    if (service.status !== ServiceStatus.InProgress) {
      throw new AppError('INVALID_TRANSITION', 'The service is not ready to complete');
    }
    const photosRequired = Boolean((service.typeSnapshot as { requirements?: { photos?: boolean } } | null)?.requirements?.photos);
    const photoIds = input.photoAttachmentIds ?? [];
    if (photoIds.length > 6) throw new AppError('VALIDATION', 'A service can have at most 6 completion photos');
    if (new Set(photoIds).size !== photoIds.length) throw new AppError('VALIDATION', 'Completion photos cannot include the same file twice');
    if (photosRequired && photoIds.length === 0) throw new AppError('VALIDATION', 'This service requires at least one photo before completion');
    for (const photoId of photoIds) {
      const attached = await Attachment.findOneAndUpdate(
        {
          _id: photoId,
          uploadedBy: userId,
          category: COMPLETION_ATTACHMENT_CATEGORY,
          mime: { $in: ['image/jpeg', 'image/png', 'image/webp'] },
          $or: [{ ownerId: null }, { ownerType: 'service', ownerId: input.serviceId }]
        },
        { $set: { ownerType: 'service', ownerId: input.serviceId, claimedAt: new Date() } },
        { session, new: true }
      );
      if (!attached) throw new AppError('VALIDATION', 'A completion photo is missing or does not belong to this driver');
    }
    const reviewRequired = (service.typeSnapshot as { reviewRequired?: boolean } | null)?.reviewRequired !== false;
    const next = reviewRequired && rules.recogniseOn === 'verified_completion' ? ServiceStatus.PendingReview : ServiceStatus.Completed;
    const moved = await moveStatus(session, input.serviceId, next, input.version, userId, { operationalCompletedAt: new Date(), photoAttachmentIds: photoIds });
    const links = [];
    for (const payment of input.payments ?? []) {
      links.push(await recordPayment(session, { serviceId: input.serviceId, amountMinor: payment.amountMinor, method: payment.method, receiverType: payment.receiverType, receiverId: payment.receiverType === 'driver' ? String(profile._id) : payment.receiverId ?? ACCOUNT.cash, sourceKey: payment.sourceKey, actorId: userId }));
    }
    for (const tip of input.tips ?? []) {
      links.push(await recordTip(session, { serviceId: input.serviceId, driverId: String(profile._id), amountMinor: tip.amountMinor, custody: tip.custody ?? rules.defaultTipCustody, sourceKey: tip.sourceKey, actorId: userId }));
    }
    if (next === ServiceStatus.Completed) await recognise(session, input.serviceId, userId);
    if (service.currentAssignmentId) {
      await ServiceAssignment.updateOne({ _id: service.currentAssignmentId, state: AssignmentState.Accepted }, { $set: { state: AssignmentState.Completed } }, { session });
    }
    await DriverProfile.updateOne({ _id: profile._id, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 }, $set: { lastCompletedAt: new Date() } }, { session });
    await recomputeDriverTracking(session, profile._id as Types.ObjectId);
    if (next === ServiceStatus.PendingReview) {
      await notifyPermission(session, 'services.review', {
        type: 'service.review_required',
        dedupKey: `service:${input.serviceId}:${input.version + 1}:review`,
        actorId: userId,
        title: 'Service waiting for review',
        body: `${service.reference} was completed and needs review.`,
        destination: serviceDestination(input.serviceId),
        subjectKey: `service:${input.serviceId}`,
        context: { serviceId: input.serviceId }
      });
    } else {
      await publishNotification(session, {
        type: 'service.completed',
        dedupKey: `service:${input.serviceId}:completed`,
        userIds: await serviceAssigner(session, input.serviceId),
        actorId: userId,
        title: 'Service completed',
        body: `${service.reference} was completed.`,
        destination: serviceDestination(input.serviceId)
      });
      await notifyDriver(session, profile._id, {
        type: 'service.completed',
        dedupKey: `service:${input.serviceId}:completed`,
        actorId: userId,
        title: 'Service completed',
        body: `${service.reference} was completed.`,
        destination: { kind: 'driver_job', id: input.serviceId }
      });
    }
    return { service: moved, links };
  });
}

export async function refundService(who: string, serviceId: string, amountMinor: number): Promise<unknown> {
  if (amountMinor <= 0) throw new AppError('VALIDATION', 'A refund must be greater than zero');
  return withTransaction(async session => {
    const service = await ServiceJob.findById(serviceId).session(session);
    if (!service) throw AppError.notFound();
    if (amountMinor > service.appliedMinor) throw new AppError('BUSINESS_RULE', 'A refund cannot exceed the amount already applied');
    const number = formatReference('RFD', await nextSeq(companyId(), 'refund'));
    const created = await Payment.create(
      [{ number, serviceId: service._id, customerId: service.customerId, kind: 'refund', amountMinor, method: 'cash', receiverType: 'company', receiverId: ACCOUNT.cash, stage: 'refund', status: 'posted', occurredAt: new Date() }] as any,
      { session, ordered: true }
    );
    const payment = created[0] as { _id: Types.ObjectId };
    const journal = await postJournal(session, {
      postingKey: `refund:${String(payment._id)}:payout`,
      date: await today(),
      module: 'payments',
      sourceType: 'refund',
      sourceId: String(payment._id),
      description: `Refund ${number}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.refunds, direction: 'debit', amountMinor, serviceId },
        { accountCode: ACCOUNT.cash, direction: 'credit', amountMinor, serviceId }
      ]
    });
    await ServiceJob.updateOne({ _id: service._id }, { $inc: { appliedMinor: -amountMinor, refundedMinor: amountMinor } }, { session });
    await writeAudit(session, { action: 'payment.refund', entityType: 'payment', entityId: String(payment._id), after: { amountMinor, journalId: journal.id } });
    return { id: String(payment._id), number, journalId: journal.id };
  });
}

export async function returnService(who: string, serviceId: string, version: number, reason: string): Promise<unknown> {
  return withTransaction(async session => {
    const current = await ServiceJob.findById(serviceId).session(session);
    const moved = await moveStatus(session, serviceId, ServiceStatus.InProgress, version, who, { returnReason: reason });
    if (current?.currentDriverId) await recomputeDriverTracking(session, current.currentDriverId);
    if (current?.currentDriverId) {
      await notifyDriver(session, current.currentDriverId, {
        type: 'service.returned',
        dedupKey: `service:${serviceId}:${version + 1}:returned`,
        actorId: who,
        title: 'Service returned',
        body: `${current.reference} was returned: ${reason}`,
        destination: { kind: 'driver_job', id: serviceId }
      });
    }
    return moved;
  });
}

export async function previewRecommendations(input: { serviceTypeId?: string; location?: PlaceInput }): Promise<unknown> {
  let needed: string[] = [];
  if (input.serviceTypeId) {
    const type = await ServiceType.findById(input.serviceTypeId);
    if (!type?.currentVersionId) throw AppError.notFound('Service type not found');
    const version = await ServiceTypeVersion.findById(type.currentVersionId);
    if (!version) throw AppError.notFound('Service type version not found');
    needed = ((version.requirements as { equipmentTags?: string[] }).equipmentTags) ?? [];
  }
  if (input.location && (input.location.lat != null || input.location.lng != null) && !hasValidCoordinates(input.location)) {
    throw new AppError('VALIDATION', 'Service location coordinates are invalid');
  }
  const origin = hasValidCoordinates(input.location) ? [input.location!.lng!, input.location!.lat!] : undefined;
  return { candidates: await rankForDispatch({ origin, needed }) };
}

export async function quoteService(input: { serviceTypeId: string; distanceKm?: number; discountMinor?: number }, canDiscount: boolean): Promise<unknown> {
  if ((input.discountMinor ?? 0) > 0 && !canDiscount) throw AppError.forbidden('Discount requires permission');
  const type = await ServiceType.findById(input.serviceTypeId);
  if (!type?.currentVersionId) throw AppError.notFound('Service type not found');
  const version = await ServiceTypeVersion.findById(type.currentVersionId);
  if (!version) throw AppError.notFound('Service type version not found');
  const rules = await companyPolicies();
  return priceService({
    method: version.pricing.method as PricingMethod,
    defaultChargeMinor: version.pricing.defaultChargeMinor,
    perKmMinor: version.pricing.perKmMinor,
    distanceKm: input.distanceKm,
    discountMinor: input.discountMinor,
    taxRateBps: rules.taxMode === 'exclusive' ? rules.taxRateBps : 0
  });
}

export async function intakeService(
  who: string,
  input: {
    intent: 'draft' | 'queue' | 'assign';
    serviceTypeId?: string;
    title?: string;
    customerId?: string;
    customerVehicleId?: string;
    customerName?: string;
    distanceKm?: number;
    discountMinor?: number;
    attributes?: Record<string, unknown>;
    location?: PlaceInput;
    destination?: PlaceInput;
    notes?: string;
    notesFormat?: 'plain' | 'html';
    contactPhone?: string;
    agreedPriceMinor?: number;
    driverId?: string;
    intakeAttachmentIds?: string[];
  },
  canDiscount: boolean,
  session: ClientSession,
  intakeIdempotencyKey: string
): Promise<unknown> {
  const existing = await ServiceJob.findOne({ intakeIdempotencyKey }).session(session);
  if (existing) return intakeBodyFromService(existing, input.intent);

  const dispatch = Boolean(input.title?.trim()) || input.agreedPriceMinor != null || input.contactPhone != null || !input.serviceTypeId;
  const created = (await createService(input, {
    canDiscount,
    contract: dispatch ? 'dispatch' : 'legacy',
    intent: input.intent,
    session,
    intakeIdempotencyKey,
    uploadedBy: who
  })) as { id: string; reference: string; status: string; version: number };
  if (input.intent === 'draft') {
    return { serviceId: created.id, reference: created.reference, status: 'draft', version: created.version, assignmentResult: 'draft', driverAccepted: false };
  }
  const submitted = (await submitService(created.id, created.version, session)) as { version: number; status: string };
  return {
    serviceId: created.id,
    reference: created.reference,
    status: submitted.status,
    version: submitted.version,
    assignmentId: null,
    assignmentResult: 'queued',
    driverAccepted: false
  };
}
