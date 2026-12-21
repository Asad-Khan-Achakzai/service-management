import { Types, type ClientSession } from 'mongoose';
import {
  ACCOUNT,
  AssignmentState,
  PaymentStatus,
  ServiceStatus,
  TipCustody,
  TipStatus,
  canTransition,
  commissionMinor,
  haversineKm,
  priceService,
  rankDrivers,
  type PricingMethod
} from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { enqueueJob } from '../../core/queue/work-queue';
import { queueNotification } from '../access/notifications';
import { User } from '../access/models';
import { postJournal } from './ledger';
import { companyPolicies } from './master';
import {
  AttendanceSession,
  CommissionEntry,
  CompensationAgreement,
  Customer,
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
  Payment
} from './models';

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function actorId(): string {
  return requireTenantContext().actor.id ?? 'user';
}

export function publicService(service: {
  _id: unknown;
  reference: string;
  status: string;
  version: number;
  typeSnapshot: unknown;
  pricingSnapshot: unknown;
  customerSnapshot?: unknown;
  location?: unknown;
  destination?: unknown;
  distanceKm?: number | null;
  paymentStatus: string;
  recognisedMinor: number;
  appliedMinor: number;
  depositMinor: number;
  currentDriverId?: Types.ObjectId | null;
  currentAssignmentId?: Types.ObjectId | null;
  civilDate: string;
  notes?: string | null;
}) {
  return {
    id: String(service._id),
    reference: service.reference,
    status: service.status,
    version: service.version,
    type: service.typeSnapshot,
    pricing: service.pricingSnapshot,
    customer: service.customerSnapshot ?? null,
    location: service.location ?? null,
    destination: service.destination ?? null,
    distanceKm: service.distanceKm ?? null,
    paymentStatus: service.paymentStatus,
    recognisedMinor: service.recognisedMinor,
    appliedMinor: service.appliedMinor,
    depositMinor: service.depositMinor,
    currentDriverId: service.currentDriverId ? String(service.currentDriverId) : null,
    currentAssignmentId: service.currentAssignmentId ? String(service.currentAssignmentId) : null,
    civilDate: service.civilDate,
    notes: service.notes ?? null
  };
}

export async function createService(input: {
  serviceTypeId: string;
  customerId?: string;
  customerVehicleId?: string;
  distanceKm?: number;
  discountMinor?: number;
  attributes?: Record<string, unknown>;
  location?: { address?: string; lat?: number; lng?: number };
  destination?: { address?: string; lat?: number; lng?: number };
  notes?: string;
}): Promise<unknown> {
  const type = await ServiceType.findById(input.serviceTypeId);
  if (!type?.currentVersionId) throw AppError.notFound('Service type not found');
  const version = await ServiceTypeVersion.findById(type.currentVersionId);
  if (!version) throw AppError.notFound('Service type version not found');
  const rules = await companyPolicies();
  const requirements = version.requirements as { pickup?: boolean; destination?: boolean };
  if (requirements.pickup && !input.location?.address && input.location?.lat == null) throw new AppError('VALIDATION', 'This service requires a pickup location');
  if (requirements.destination && !input.destination?.address && input.destination?.lat == null) throw new AppError('VALIDATION', 'This service requires a destination');
  for (const field of version.fields as { key: string; required: boolean }[]) {
    if (field.required && (input.attributes?.[field.key] == null || input.attributes[field.key] === '')) throw new AppError('VALIDATION', `Missing required field ${field.key}`);
  }
  const quote = priceService({
    method: version.pricing.method as PricingMethod,
    defaultChargeMinor: version.pricing.defaultChargeMinor,
    perKmMinor: version.pricing.perKmMinor,
    distanceKm: input.distanceKm,
    discountMinor: input.discountMinor,
    taxRateBps: rules.taxMode === 'exclusive' ? rules.taxRateBps : 0
  });
  let customerSnapshot = null;
  if (input.customerId) {
    const customer = await Customer.findById(input.customerId);
    if (!customer) throw AppError.notFound('Customer not found');
    customerSnapshot = { name: customer.name, phones: customer.phones, isCreditCustomer: customer.isCreditCustomer };
  }
  const reference = formatReference('SRV', await nextSeq(companyId(), 'service'));
  const point = (place?: { address?: string; lat?: number; lng?: number }) =>
    place ? { address: place.address ?? null, coordinates: place.lat != null && place.lng != null ? [place.lng, place.lat] : undefined } : null;
  return withTransaction(async session => {
    const created = await ServiceJob.create(
      [
        {
          reference,
          status: ServiceStatus.Draft,
          version: 0,
          serviceTypeId: type._id,
          typeVersionId: version._id,
          typeSnapshot: { name: type.name, code: type.code, version: version.version, pricing: version.pricing, requirements: version.requirements, reviewRequired: version.reviewRequired, fields: version.fields },
          customerId: input.customerId ?? null,
          customerVehicleId: input.customerVehicleId ?? null,
          customerSnapshot,
          location: point(input.location),
          destination: point(input.destination),
          distanceKm: input.distanceKm ?? null,
          attributes: input.attributes ?? {},
          pricingSnapshot: quote,
          notes: input.notes ?? null,
          paymentStatus: PaymentStatus.Unpaid,
          recognisedMinor: 0,
          appliedMinor: 0,
          depositMinor: 0,
          refundedMinor: 0,
          recognitionSeq: 1,
          civilDate: today()
        }
      ] as any,
      { session, ordered: true }
    );
    const service = created[0] as { _id: Types.ObjectId };
    await ServiceEvent.create([{ serviceId: service._id, type: 'created', toStatus: ServiceStatus.Draft, actorId: actorId(), at: new Date() }] as any, { session, ordered: true });
    await writeAudit(session, { action: 'service.create', entityType: 'service', entityId: String(service._id), after: { reference, netMinor: quote.netMinor } });
    return { id: String(service._id), reference, status: ServiceStatus.Draft, pricing: quote, version: 0 };
  });
}

export async function listServices(filter: { status?: string; driverId?: string } = {}): Promise<unknown[]> {
  const query: Record<string, unknown> = {};
  if (filter.status) query.status = filter.status;
  if (filter.driverId) query.currentDriverId = filter.driverId;
  const rows = await ServiceJob.find(query).sort({ createdAt: -1 }).limit(100);
  return rows.map(publicService);
}

export async function getService(id: string): Promise<unknown> {
  const service = await ServiceJob.findById(id);
  if (!service) throw AppError.notFound();
  const events = await ServiceEvent.find({ serviceId: service._id }).sort({ at: 1 });
  const payments = await Payment.find({ serviceId: service._id });
  return {
    ...publicService(service),
    events: events.map(event => ({ type: event.type, fromStatus: event.fromStatus, toStatus: event.toStatus, at: event.at })),
    payments: payments.map(payment => ({ id: String(payment._id), amountMinor: payment.amountMinor, method: payment.method, stage: payment.stage, status: payment.status }))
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

export async function submitService(id: string, version: number): Promise<unknown> {
  return withTransaction(session => moveStatus(session, id, ServiceStatus.PendingAssignment, version, actorId()));
}

export async function cancelService(id: string, version: number, reason: string): Promise<unknown> {
  return withTransaction(session => moveStatus(session, id, ServiceStatus.Cancelled, version, actorId(), { cancelReason: reason }));
}

export async function recommendDrivers(serviceId: string): Promise<unknown> {
  const service = await ServiceJob.findById(serviceId);
  if (!service) throw AppError.notFound();
  const rules = await companyPolicies();
  const profiles = await DriverProfile.find({ dispatchable: true }).limit(100);
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) }, employmentStatus: 'active' });
  const active = new Set(employees.map(employee => String(employee._id)));
  const sessions = await AttendanceSession.find({ employeeId: { $in: employees.map(employee => employee._id) }, open: true });
  const checkedIn = new Set(sessions.map(session => String(session.employeeId)));
  const live = await DriverLiveState.find({ driverId: { $in: profiles.map(profile => profile._id) } });
  const liveBy = new Map(live.map(row => [String(row.driverId), row]));
  const origin = (service.location as { coordinates?: number[] } | null)?.coordinates;
  const needed = ((service.typeSnapshot as { requirements?: { equipmentTags?: string[] } }).requirements?.equipmentTags) ?? [];
  const candidates = profiles.map(profile => {
    let hardReason: string | undefined;
    if (!active.has(String(profile.employeeId))) hardReason = 'Employment is not active';
    else if (rules.requireAttendance && !checkedIn.has(String(profile.employeeId))) hardReason = 'Not checked in';
    else if (profile.liveServiceCount >= profile.maxLiveServices) hardReason = 'At the live service limit';
    const missing = needed.filter(tag => !profile.capabilityTags.includes(tag));
    if (!hardReason && missing.length) hardReason = `Missing equipment: ${missing.join(', ')}`;
    const point = liveBy.get(String(profile._id))?.location?.coordinates;
    const distanceKm = origin && point && origin.length === 2 && point.length === 2 ? haversineKm({ lng: origin[0]!, lat: origin[1]! }, { lng: point[0]!, lat: point[1]! }) : 999;
    return {
      id: String(profile._id),
      name: employees.find(employee => String(employee._id) === String(profile.employeeId))?.name,
      hardOk: !hardReason,
      hardReason,
      distanceKm,
      assignedToday: 0,
      assignmentsInWindow: 0,
      minutesSinceAssigned: profile.lastAssignedAt ? (Date.now() - profile.lastAssignedAt.getTime()) / 60000 : 10000,
      liveServices: profile.liveServiceCount
    };
  });
  return rankDrivers(candidates).map(row => ({ ...row, name: candidates.find(candidate => candidate.id === row.id)?.name }));
}

export async function assignDriver(who: string, serviceId: string, driverId: string, version: number, overrideReason?: string): Promise<unknown> {
  const rules = await companyPolicies();
  return withTransaction(async session => {
    const service = await ServiceJob.findById(serviceId).session(session);
    if (!service) throw AppError.notFound();
    if (service.status !== ServiceStatus.PendingAssignment) throw new AppError('INVALID_TRANSITION', 'Only a service waiting for assignment can be assigned');
    if (service.version !== version) throw new AppError('STALE_VERSION', 'The service was updated by someone else');
    const driver = await DriverProfile.findById(driverId).session(session);
    if (!driver?.dispatchable) throw new AppError('BUSINESS_RULE', 'That driver cannot be dispatched');
    const employee = await Employee.findById(driver.employeeId).session(session);
    if (!employee || employee.employmentStatus !== 'active') throw new AppError('BUSINESS_RULE', 'That driver is not an active employee');
    if (rules.requireAttendance) {
      const open = await AttendanceSession.findOne({ employeeId: driver.employeeId, open: true }).session(session);
      if (!open) throw new AppError('BUSINESS_RULE', 'The driver is not checked in');
    }
    const claimed = await DriverProfile.findOneAndUpdate(
      { _id: driver._id, dispatchable: true, liveServiceCount: { $lt: driver.maxLiveServices } },
      { $inc: { liveServiceCount: 1 }, $set: { lastAssignedAt: new Date() } },
      { session, new: true }
    );
    if (!claimed) throw new AppError('CONFLICT', 'That driver was just assigned to another service');
    const expiresAt = new Date(Date.now() + rules.offerTimeoutMinutes * 60 * 1000);
    const created = await ServiceAssignment.create(
      [{ serviceId: service._id, driverId: driver._id, role: 'primary', state: AssignmentState.Offered, offeredAt: new Date(), expiresAt, overrideReason: overrideReason ?? null, assignedBy: who }] as any,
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
    if (employee.userId) {
      await queueNotification(session, { companyId: companyId(), userIds: [employee.userId as Types.ObjectId], type: 'dispatch.offered', title: 'New service offer', body: `${service.reference} is waiting for your response`, link: '/driver' });
    }
    await writeAudit(session, { action: 'service.assign', entityType: 'service', entityId: serviceId, after: { driverId } });
    return { id: String(assignment._id), serviceId, status: ServiceStatus.Assigned, expiresAt };
  });
}

export async function driverForUser(userId: string) {
  const user = await User.findById(userId);
  if (!user?.employeeId) throw AppError.notFound('No driver profile is linked to this login');
  const profile = await DriverProfile.findOne({ employeeId: user.employeeId });
  if (!profile) throw AppError.notFound('No driver profile is linked to this login');
  return profile;
}

export async function respondToAssignment(userId: string, assignmentId: string, decision: 'accepted' | 'rejected', reason?: string): Promise<unknown> {
  const profile = await driverForUser(userId);
  return withTransaction(async session => {
    const assignment = await ServiceAssignment.findById(assignmentId).session(session);
    if (!assignment || String(assignment.driverId) !== String(profile._id)) throw AppError.notFound();
    if (assignment.state !== AssignmentState.Offered) throw new AppError('INVALID_TRANSITION', 'This offer is no longer open');
    if (assignment.expiresAt.getTime() <= Date.now()) {
      await releaseOffer(session, assignment._id as Types.ObjectId, AssignmentState.Expired);
      throw new AppError('INVALID_TRANSITION', 'This offer has expired');
    }
    if (decision === 'rejected' && !reason) throw new AppError('VALIDATION', 'A rejection reason is required');
    const next = decision === 'accepted' ? AssignmentState.Accepted : AssignmentState.Rejected;
    const updated = await ServiceAssignment.findOneAndUpdate({ _id: assignment._id, state: AssignmentState.Offered }, { $set: { state: next, respondedAt: new Date(), rejectReason: reason ?? null } }, { session });
    if (!updated) throw new AppError('CONFLICT', 'This offer was already answered');
    if (decision === 'accepted') {
      await ServiceJob.updateOne({ _id: assignment.serviceId }, { $set: { status: ServiceStatus.Accepted }, $inc: { version: 1 } }, { session });
    } else {
      await DriverProfile.updateOne({ _id: profile._id, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
      await ServiceJob.updateOne({ _id: assignment.serviceId, currentAssignmentId: assignment._id }, { $set: { status: ServiceStatus.PendingAssignment, currentAssignmentId: null, currentDriverId: null }, $inc: { version: 1 } }, { session });
    }
    return { id: assignmentId, state: next };
  });
}

export async function releaseOffer(session: ClientSession, assignmentId: Types.ObjectId, state: string): Promise<void> {
  const assignment = await ServiceAssignment.findOneAndUpdate({ _id: assignmentId, state: AssignmentState.Offered }, { $set: { state, respondedAt: new Date() } }, { session, new: true });
  if (!assignment) return;
  await DriverProfile.updateOne({ _id: assignment.driverId, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 } }, { session });
  await ServiceJob.updateOne({ _id: assignment.serviceId, currentAssignmentId: assignment._id }, { $set: { status: ServiceStatus.PendingAssignment, currentAssignmentId: null, currentDriverId: null }, $inc: { version: 1 } }, { session });
}

export async function expireOffer(assignmentId: string): Promise<void> {
  await withTransaction(session => releaseOffer(session, new Types.ObjectId(assignmentId), AssignmentState.Expired));
}

export async function driverAdvance(userId: string, serviceId: string, to: string, version: number): Promise<unknown> {
  const profile = await driverForUser(userId);
  const service = await ServiceJob.findById(serviceId);
  if (!service || String(service.currentDriverId) !== String(profile._id)) throw AppError.notFound();
  return withTransaction(session => moveStatus(session, serviceId, to, version, userId));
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
    date: today(),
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
    await DriverOpenItem.create([{ driverId: input.receiverId, kind: 'collection', direction: 'driver_owes', sourceType: 'payment', sourceId: String(payment._id), serviceId: service._id, amountMinor: input.amountMinor, settledMinor: 0, reservedMinor: 0, status: 'open', date: today() }] as any, { session, ordered: true });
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
      date: today(),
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
      date: today(),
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
        date: today(),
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
      await DriverOpenItem.create([{ driverId: service.currentDriverId, kind: 'commission', direction: 'company_owes', sourceType: 'commission', sourceId: String((entry[0] as { _id: unknown })._id), serviceId, amountMinor: amount, settledMinor: 0, reservedMinor: 0, status: 'open', date: today() }] as any, { session, ordered: true });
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
      date: today(),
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
    await DriverOpenItem.create([{ driverId: input.driverId, kind: 'tip_payable', direction: 'company_owes', sourceType: 'tip', sourceId: String(tip._id), serviceId: input.serviceId, amountMinor: input.amountMinor, settledMinor: 0, reservedMinor: 0, status: 'open', date: today() }] as any, { session, ordered: true });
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
    const reviewRequired = (service.typeSnapshot as { reviewRequired?: boolean }).reviewRequired !== false;
    const next = reviewRequired && rules.recogniseOn === 'verified_completion' ? ServiceStatus.PendingReview : ServiceStatus.Completed;
    const moved = await moveStatus(session, input.serviceId, next, input.version, userId, { operationalCompletedAt: new Date() });
    const links = [];
    for (const payment of input.payments ?? []) {
      links.push(await recordPayment(session, { serviceId: input.serviceId, amountMinor: payment.amountMinor, method: payment.method, receiverType: payment.receiverType, receiverId: payment.receiverType === 'driver' ? String(profile._id) : payment.receiverId ?? ACCOUNT.cash, sourceKey: payment.sourceKey, actorId: userId }));
    }
    for (const tip of input.tips ?? []) {
      links.push(await recordTip(session, { serviceId: input.serviceId, driverId: String(profile._id), amountMinor: tip.amountMinor, custody: tip.custody ?? TipCustody.DriverRetained, sourceKey: tip.sourceKey, actorId: userId }));
    }
    if (next === ServiceStatus.Completed) await recognise(session, input.serviceId, userId);
    await DriverProfile.updateOne({ _id: profile._id, liveServiceCount: { $gt: 0 } }, { $inc: { liveServiceCount: -1 }, $set: { lastCompletedAt: new Date() } }, { session });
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
      date: today(),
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
