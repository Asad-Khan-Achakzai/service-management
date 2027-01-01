import { Types, type ClientSession } from 'mongoose';
import { AppError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { publishNotification } from '../notifications/publish';
import { usersWithPermission } from '../notifications/recipients';
import { notifyEmployee, notifyPermission } from '../notifications/business-events';
import { User } from '../access/models';
import { companyPolicies } from './master';
import { companyTimezone, civilDateInZone } from './timezone';
import { attendanceNow } from './attendance-clock';
import { addDays, resolveAssignment, weekdayOf } from './shifts';
import { departureFor, shiftWindow, zonedInstant } from './attendance-rules';
import { sessionEndAt } from './attendance-day';
import {
  AttendanceCorrection,
  AttendanceEvent,
  AttendanceSession,
  DriverLiveState,
  DriverProfile,
  Employee,
  ExceptionalCheckIn,
  LeaveRequest,
  OperationalAuthorization
} from './models';
import { Attachment } from '../../core/files/attachment.model';
import { claimAttachment } from '../../core/files/media-claim';
import { MAX_WORKFORCE_ATTACHMENTS, WORKFORCE_ATTACHMENT_CATEGORY } from '@vsp/shared';
import { intakeAttachmentMeta } from './services';

function actorId(): string {
  return requireTenantContext().actor.id ?? requireTenantContext().actor.label;
}

async function writeEvent(session: ClientSession, input: { sessionId?: Types.ObjectId | null; employeeId: Types.ObjectId; type: string; payload?: Record<string, unknown> }) {
  await AttendanceEvent.create([{
    sessionId: input.sessionId ?? null,
    employeeId: input.employeeId,
    type: input.type,
    at: attendanceNow(),
    actor: actorId(),
    payload: input.payload ?? {}
  }], { session });
}

async function nextShiftStart(employeeId: string, after: Date, timeZone: string): Promise<Date | null> {
  const startDate = civilDateInZone(after, timeZone);
  for (let i = 0; i < 8; i++) {
    const date = addDays(startDate, i);
    const resolved = await resolveAssignment(employeeId, date);
    if (!resolved.assignment || !resolved.times) continue;
    if (!resolved.assignment.workingDays.includes(weekdayOf(date))) continue;
    const window = shiftWindow(date, resolved.times, timeZone, 0);
    if (window.start > after) return window.start;
  }
  return null;
}

export async function runAttendanceCloseout(): Promise<{ flagged: number; notified: number; closed: number }> {
  const rules = await companyPolicies();
  const timeZone = await companyTimezone();
  const now = attendanceNow();
  const open = await AttendanceSession.find({ open: true });
  let flagged = 0;
  let notified = 0;
  let closed = 0;
  for (const row of open) {
    const end = sessionEndAt(row, timeZone);
    if (!end) continue;
    if (!row.scheduledEndAt) {
      await AttendanceSession.updateOne({ _id: row._id, $or: [{ scheduledEndAt: null }, { scheduledEndAt: { $exists: false } }] }, { $set: { scheduledEndAt: end } });
      row.scheduledEndAt = end;
    }
    const missingAt = new Date(end.getTime() + rules.missingCheckoutAfterMinutes * 60_000);
    if (row.lifecycle === 'open' && now >= missingAt) {
      await withTransaction(async session => {
        const updated = await AttendanceSession.findOneAndUpdate(
          { _id: row._id, open: true, lifecycle: 'open' },
          { $set: { lifecycle: 'missing_checkout', hoursStatus: 'unconfirmed' } },
          { new: true, session }
        );
        if (!updated) return;
        const live = await DriverProfile.findOne({ employeeId: row.employeeId }).session(session);
        const state = live ? await DriverLiveState.findOne({ driverId: live._id }).session(session) : null;
        await writeEvent(session, {
          sessionId: row._id as Types.ObjectId,
          employeeId: row.employeeId,
          type: 'missing_checkout',
          payload: { scheduledEndAt: end, lastHeartbeatAt: state?.lastHeartbeatAt ?? null, lastLocation: state?.location ?? null }
        });
        flagged += 1;
      });
    }
    const current = await AttendanceSession.findById(row._id);
    if (!current || current.lifecycle !== 'missing_checkout') continue;
    if (!current.missingCheckoutNotifiedAt) {
      await withTransaction(async session => {
        const updated = await AttendanceSession.findOneAndUpdate(
          { _id: current._id, lifecycle: 'missing_checkout', missingCheckoutNotifiedAt: null },
          { $set: { missingCheckoutNotifiedAt: now } },
          { new: true, session }
        );
        if (!updated) return;
        const employee = await Employee.findById(current.employeeId).session(session);
        const own = employee?.userId ? String(employee.userId) : null;
        const key = `attendance:${String(current._id)}:missing_checkout`;
        if (own) {
          await publishNotification(session, {
            type: 'attendance.missing_checkout',
            dedupKey: key,
            userIds: [own],
            title: 'You have not checked out',
            body: 'Your shift has ended. Check out, or ask for a correction if you already left.',
            destination: { kind: 'my_attendance' }
          });
        }
        await publishNotification(session, {
          type: 'attendance.missing_checkout',
          dedupKey: key,
          userIds: (await usersWithPermission(session, ['attendance.decide'])).filter(id => id !== own),
          title: 'Missing check-out',
          body: `${employee?.name ?? 'An employee'} has not checked out after the shift ended.`,
          destination: { kind: 'attendance_session', id: String(current._id) },
          requires: ['attendance.decide']
        });
        await writeEvent(session, { sessionId: current._id as Types.ObjectId, employeeId: current.employeeId, type: 'missing_checkout_notified' });
        notified += 1;
      });
    }
    const ready = await AttendanceSession.findById(row._id);
    if (!ready || ready.lifecycle !== 'missing_checkout' || !ready.missingCheckoutNotifiedAt) continue;
    const autoAt = new Date(end.getTime() + rules.autoCloseAfterMinutes * 60_000);
    const nextStart = await nextShiftStart(String(ready.employeeId), end, timeZone);
    const closeAt = nextStart && nextStart < autoAt ? nextStart : autoAt;
    if (now < closeAt) continue;
    await withTransaction(async session => {
      const updated = await AttendanceSession.findOneAndUpdate(
        { _id: ready._id, open: true, lifecycle: 'missing_checkout', missingCheckoutNotifiedAt: { $ne: null } },
        { $set: { open: false, lifecycle: 'auto_closed', autoClosedAt: now, closeReason: 'auto_closed', hoursStatus: 'unconfirmed', checkOutAt: null, workedMinutes: null } },
        { new: true, session }
      );
      if (!updated) return;
      await writeEvent(session, { sessionId: ready._id as Types.ObjectId, employeeId: ready.employeeId, type: 'auto_closed' });
      await notifyEmployee(session, ready.employeeId, {
        type: 'attendance.closed',
        dedupKey: `attendance:${String(ready._id)}:closed`,
        title: 'Attendance closed',
        body: 'Your attendance was closed because check-out was missing.',
        destination: { kind: 'my_attendance' }
      });
      closed += 1;
    });
  }
  return { flagged, notified, closed };
}

export async function forceClose(sessionId: string, reason: string, actor: string): Promise<unknown> {
  if (!reason.trim()) throw new AppError('VALIDATION', 'A reason is required to force-close attendance');
  return withTransaction(async session => {
    const row = await AttendanceSession.findById(sessionId).session(session);
    if (!row || !row.open) throw new AppError('BUSINESS_RULE', 'There is no open attendance session');
    const updated = await AttendanceSession.findOneAndUpdate(
      { _id: row._id, open: true },
      { $set: { open: false, lifecycle: 'force_closed', closeReason: reason.trim(), hoursStatus: 'unconfirmed', checkOutAt: null, workedMinutes: null } },
      { new: true, session }
    );
    await writeEvent(session, { sessionId: row._id as Types.ObjectId, employeeId: row.employeeId, type: 'force_closed', payload: { reason, actor } });
    await writeAudit(session, { action: 'attendance.force_close', entityType: 'attendance_session', entityId: sessionId, before: { lifecycle: row.lifecycle, checkOutAt: row.checkOutAt }, after: { lifecycle: 'force_closed', reason } });
    await notifyEmployee(session, row.employeeId, {
      type: 'attendance.closed',
      dedupKey: `attendance:${sessionId}:closed`,
      actorId: actor,
      title: 'Attendance closed',
      body: `Your attendance was closed: ${reason.trim()}`,
      destination: { kind: 'my_attendance' }
    });
    return { id: sessionId, lifecycle: updated?.lifecycle, hoursStatus: 'unconfirmed', checkOutAt: null };
  });
}

export async function requestCorrection(userId: string, sessionId: string, input: { requestedCheckOutAt: string; reason: string; attachmentIds?: string[] }): Promise<unknown> {
  if (!input.reason.trim()) throw new AppError('VALIDATION', 'A correction reason is required');
  const user = await User.findById(userId);
  const row = await AttendanceSession.findById(sessionId);
  if (!row) throw AppError.notFound();
  if (!user?.employeeId || String(user.employeeId) !== String(row.employeeId)) throw AppError.notFound();
  const pending = await AttendanceCorrection.findOne({ sessionId: row._id, status: 'pending' });
  if (pending) throw new AppError('BUSINESS_RULE', 'A correction is already pending for this session');
  const requestedCheckOutAt = new Date(input.requestedCheckOutAt);
  if (Number.isNaN(requestedCheckOutAt.getTime())) throw new AppError('VALIDATION', 'Requested check-out time is invalid');
  if (requestedCheckOutAt <= row.checkInAt) throw new AppError('BUSINESS_RULE', 'Requested check-out must be after check-in');
  if (requestedCheckOutAt > attendanceNow()) throw new AppError('BUSINESS_RULE', 'Requested check-out cannot be in the future');
  const attachmentIds = input.attachmentIds ?? [];
  if (attachmentIds.length > MAX_WORKFORCE_ATTACHMENTS) throw new AppError('VALIDATION', 'A leave or correction request can have at most 2 attachments');
  if (new Set(attachmentIds).size !== attachmentIds.length) throw new AppError('VALIDATION', 'Attachments cannot include the same file twice');
  return withTransaction(async session => {
    const [created] = await AttendanceCorrection.create([{
      sessionId: row._id,
      employeeId: row.employeeId,
      requestedCheckOutAt,
      reason: input.reason.trim(),
      status: 'pending',
      requestedBy: userId,
      previous: { checkOutAt: row.checkOutAt, hoursStatus: row.hoursStatus, lifecycle: row.lifecycle },
      attachmentIds: []
    }], { session });
    if (!created) throw new AppError('VALIDATION', 'The correction could not be saved');
    for (const attachmentId of attachmentIds) {
      await claimAttachment(session, { attachmentId, uploadedBy: userId, category: WORKFORCE_ATTACHMENT_CATEGORY, ownerType: 'correction', ownerId: String(created._id) });
    }
    if (attachmentIds.length) await AttendanceCorrection.updateOne({ _id: created._id }, { $set: { attachmentIds } }, { session });
    await notifyPermission(session, 'attendance.decide', {
      type: 'attendance.correction_requested',
      dedupKey: `correction:${String(created._id)}:requested`,
      actorId: userId,
      title: 'Attendance correction',
      body: `${user?.name ?? 'An employee'} asked to correct a check-out.`,
      destination: { kind: 'attendance_approvals' },
      subjectKey: `correction:${String(created._id)}`
    });
    return { id: String(created._id), status: created.status, attachmentIds };
  });
}

export async function decideCorrection(id: string, decision: 'approved' | 'rejected', actor: string): Promise<unknown> {
  return withTransaction(async session => {
    const correction = await AttendanceCorrection.findById(id).session(session);
    if (!correction || correction.status !== 'pending') throw AppError.notFound();
    if (correction.requestedBy === actor) throw new AppError('BUSINESS_RULE', 'You cannot approve your own correction');
    correction.status = decision;
    correction.decidedBy = actor;
    correction.decidedAt = attendanceNow();
    await correction.save({ session });
    if (decision === 'approved') {
      const row = await AttendanceSession.findById(correction.sessionId).session(session);
      if (!row) throw AppError.notFound();
      if (correction.requestedCheckOutAt <= row.checkInAt) throw new AppError('BUSINESS_RULE', 'Requested check-out must be after check-in');
      const timeZone = await companyTimezone();
      const end = sessionEndAt(row, timeZone);
      const departure = end ? departureFor(correction.requestedCheckOutAt, end) : { departure: 'on_time' as const, earlyLeaveMinutes: 0, extraMinutes: 0 };
      const workedMinutes = Math.max(0, Math.round((correction.requestedCheckOutAt.getTime() - row.checkInAt.getTime()) / 60_000));
      await AttendanceSession.updateOne(
        { _id: row._id },
        { $set: { open: false, checkOutAt: correction.requestedCheckOutAt, lifecycle: 'closed', hoursStatus: 'confirmed', workedMinutes, departure: departure.departure, earlyLeaveMinutes: departure.earlyLeaveMinutes, extraMinutes: departure.extraMinutes } },
        { session }
      );
    }
    await writeAudit(session, { action: 'attendance.correction.decide', entityType: 'attendance_correction', entityId: id, after: { decision, previous: correction.previous } });
    await publishNotification(session, {
      type: 'attendance.correction_decided',
      dedupKey: `correction:${id}:decided`,
      userIds: [correction.requestedBy],
      actorId: actor,
      title: decision === 'approved' ? 'Correction approved' : 'Correction rejected',
      body: `Your attendance correction was ${decision}.`,
      destination: { kind: 'my_attendance' }
    });
    return { id, status: decision };
  });
}

export async function requestExceptionalCheckIn(userId: string, input: { reason: string; selfieAttachmentId: string; lat?: number; lng?: number; accuracy?: number }): Promise<unknown> {
  if (!input.reason.trim()) throw new AppError('VALIDATION', 'A reason is required');
  const user = await User.findById(userId);
  if (!user?.employeeId) throw AppError.notFound();
  const rules = await companyPolicies();
  if (rules.requireGps && (input.lat == null || input.lng == null)) throw new AppError('VALIDATION', 'This company requires a GPS fix at check-in');
  if (rules.requireGps && input.accuracy == null) throw new AppError('VALIDATION', 'GPS accuracy is required for check-in');
  if (rules.requireGps && input.accuracy != null && input.accuracy > rules.maxGpsAccuracyMeters) throw new AppError('VALIDATION', 'GPS accuracy is too low for check-in');
  const selfie = await Attachment.findById(input.selfieAttachmentId);
  if (!selfie || selfie.uploadedBy !== userId || selfie.category !== 'selfie' || !selfie.mime.startsWith('image/')) throw new AppError('VALIDATION', 'A selfie is required at check-in.');
  return withTransaction(async session => {
    const [created] = await ExceptionalCheckIn.create(
      [{
        employeeId: user.employeeId,
        reason: input.reason.trim(),
        selfieAttachmentId: input.selfieAttachmentId,
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        accuracy: input.accuracy ?? null,
        status: 'pending',
        requestedBy: userId
      }] as any,
      { session, ordered: true }
    );
    if (!created) throw new AppError('VALIDATION', 'The exceptional check-in could not be saved');
    await notifyPermission(session, 'attendance.decide', {
      type: 'attendance.exception_requested',
      dedupKey: `exception:${String(created._id)}:requested`,
      actorId: userId,
      title: 'Exceptional check-in',
      body: `${user.name} asked for an exceptional check-in.`,
      destination: { kind: 'attendance_approvals' },
      subjectKey: `exception:${String(created._id)}`
    });
    return { id: String(created._id), status: 'pending' };
  });
}

export async function decideExceptionalCheckIn(id: string, decision: 'approved' | 'rejected', actor: string): Promise<unknown> {
  return withTransaction(async session => {
    const request = await ExceptionalCheckIn.findById(id).session(session);
    if (!request || request.status !== 'pending') throw AppError.notFound();
    request.status = decision;
    request.decidedBy = actor;
    request.decidedAt = attendanceNow();
    if (decision === 'approved') {
      if (await AttendanceSession.findOne({ employeeId: request.employeeId, open: true }).session(session)) {
        throw new AppError('BUSINESS_RULE', 'This employee already has an open attendance session');
      }
      const timeZone = await companyTimezone();
      const workDate = civilDateInZone(attendanceNow(), timeZone);
      const resolved = await resolveAssignment(String(request.employeeId), workDate);
      const punctuality = resolved.assignment ? 'exceptional' : 'unscheduled';
      const window = resolved.times ? shiftWindow(workDate, resolved.times, timeZone, 0) : null;
      const snapshot = resolved.times && window ? {
        name: resolved.times.name,
        startMinutes: resolved.times.startMinutes,
        endMinutes: resolved.times.endMinutes,
        graceMinutes: resolved.times.graceMinutes,
        scheduledStartAt: window.start,
        scheduledEndAt: window.end
      } : null;
      const created = await AttendanceSession.create([{
        employeeId: request.employeeId,
        date: workDate,
        open: true,
        checkInAt: attendanceNow(),
        selfieAttachmentId: request.selfieAttachmentId,
        checkInLocation: request.lat != null && request.lng != null ? { type: 'Point', coordinates: [request.lng, request.lat] } : null,
        checkInAccuracy: request.accuracy ?? null,
        lateMinutes: 0,
        result: 'open',
        shiftId: resolved.shift?._id ?? null,
        shiftSnapshot: snapshot,
        scheduledEndAt: window?.end ?? null,
        lifecycle: 'open',
        punctuality,
        hoursStatus: 'unconfirmed'
      }], { session });
      request.sessionId = created[0]!._id as Types.ObjectId;
    }
    await request.save({ session });
    await writeAudit(session, { action: 'attendance.exception.decide', entityType: 'exceptional_checkin', entityId: id, after: { decision } });
    await publishNotification(session, {
      type: 'attendance.exception_decided',
      dedupKey: `exception:${id}:decided`,
      userIds: [request.requestedBy],
      actorId: actor,
      title: decision === 'approved' ? 'Exceptional check-in approved' : 'Exceptional check-in rejected',
      body: `Your exceptional check-in was ${decision}.`,
      destination: { kind: 'my_attendance' }
    });
    return { id, status: decision, sessionId: request.sessionId ? String(request.sessionId) : null };
  });
}

async function actorNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const objectIds = unique.filter(id => Types.ObjectId.isValid(id));
  const users = objectIds.length ? await User.find({ _id: { $in: objectIds } }) : [];
  return new Map(users.map(user => [String(user._id), user.name]));
}

export async function listLeave(): Promise<unknown[]> {
  const rows = await LeaveRequest.find({}).sort({ createdAt: -1 }).limit(200);
  const employees = await Employee.find({ _id: { $in: rows.map(row => row.employeeId) } });
  const names = new Map(employees.map(row => [String(row._id), { name: row.name, code: row.code }]));
  const actors = await actorNames(rows.map(row => row.decidedBy));
  return Promise.all(rows.map(async row => ({
    id: String(row._id),
    employeeId: String(row.employeeId),
    employeeName: names.get(String(row.employeeId))?.name ?? null,
    employeeCode: names.get(String(row.employeeId))?.code ?? null,
    type: row.type,
    from: row.from,
    to: row.to,
    reason: row.reason,
    status: row.status,
    createdAt: row.createdAt ?? null,
    decidedBy: row.decidedBy ?? null,
    decidedByName: row.decidedBy ? actors.get(row.decidedBy) ?? row.decidedBy : null,
    decidedAt: row.decidedAt ?? null,
    attachmentIds: (row.attachmentIds ?? []).map(id => String(id)),
    attachments: await intakeAttachmentMeta(row.attachmentIds)
  })));
}

export async function createOperationalAuthorization(actor: string, input: { employeeId: string; reason: string; startsAt: string; expiresAt: string }): Promise<unknown> {
  if (!input.reason.trim()) throw new AppError('VALIDATION', 'A reason is required');
  const employee = await Employee.findById(input.employeeId);
  if (!employee) throw AppError.notFound();
  const startsAt = new Date(input.startsAt);
  const expiresAt = new Date(input.expiresAt);
  if (!(expiresAt > startsAt)) throw new AppError('VALIDATION', 'Expiry must be after the start');
  if (expiresAt.getTime() - startsAt.getTime() > 24 * 60 * 60_000) throw new AppError('VALIDATION', 'Operational authorization cannot last more than 24 hours');
  const timeZone = await companyTimezone();
  const date = civilDateInZone(startsAt, timeZone);
  let cap = zonedInstant(addDays(date, 1), 0, timeZone);
  for (const workDate of [addDays(date, -1), date, addDays(date, 1)]) {
    const resolved = await resolveAssignment(input.employeeId, workDate);
    if (!resolved.times || resolved.times.endMinutes > resolved.times.startMinutes) continue;
    const window = shiftWindow(workDate, resolved.times, timeZone, 0);
    if (window.end > cap) cap = window.end;
  }
  const hardCap = new Date(Math.min(cap.getTime(), startsAt.getTime() + 24 * 60 * 60_000));
  if (expiresAt > hardCap) throw new AppError('VALIDATION', 'Operational authorization cannot last beyond the company day and the next overnight window');
  return withTransaction(async session => {
    const [created] = await OperationalAuthorization.create(
      [{
        employeeId: employee._id,
        reason: input.reason.trim(),
        startsAt,
        expiresAt,
        createdBy: actor
      }] as any,
      { session, ordered: true }
    );
    if (!created) throw new AppError('VALIDATION', 'The authorization could not be saved');
    await notifyEmployee(session, employee._id, {
      type: 'authorization.changed',
      dedupKey: `authorization:${String(created._id)}:granted`,
      actorId: actor,
      title: 'Operational authorization granted',
      body: input.reason.trim(),
      destination: { kind: 'my_attendance' }
    });
    return { id: String(created._id), employeeId: input.employeeId, startsAt, expiresAt };
  });
}

export async function revokeOperationalAuthorization(id: string, actor: string): Promise<unknown> {
  return withTransaction(async session => {
    const row = await OperationalAuthorization.findById(id).session(session);
    if (!row) throw AppError.notFound();
    row.revokedAt = attendanceNow();
    row.revokedBy = actor;
    await row.save({ session });
    await notifyEmployee(session, row.employeeId, {
      type: 'authorization.changed',
      dedupKey: `authorization:${id}:revoked`,
      actorId: actor,
      title: 'Operational authorization revoked',
      body: row.reason,
      destination: { kind: 'my_attendance' }
    });
    return { id, revokedAt: row.revokedAt };
  });
}

export async function activeOperationalAuthorization(employeeId: string, now = attendanceNow()) {
  return OperationalAuthorization.findOne({
    employeeId,
    revokedAt: null,
    startsAt: { $lte: now },
    expiresAt: { $gt: now }
  });
}

export async function dispatchEligibility(employeeId: string): Promise<string | null> {
  const employee = await Employee.findById(employeeId);
  if (!employee || employee.employmentStatus !== 'active') return 'Employment is not active';
  const rules = await companyPolicies();
  const now = attendanceNow();
  const timeZone = await companyTimezone();
  const date = civilDateInZone(now, timeZone);
  const open = await AttendanceSession.findOne({ employeeId, open: true });
  if (rules.requireAttendance && !open) return 'Not checked in';
  const leave = await LeaveRequest.findOne({ employeeId, status: 'approved', from: { $lte: date }, to: { $gte: date } });
  const auth = await activeOperationalAuthorization(employeeId, now);
  if (leave && !(open && (open.punctuality === 'exceptional' || open.punctuality === 'unscheduled') && auth)) return 'On approved leave';
  const current = await resolveAssignment(employeeId, date);
  const previous = await resolveAssignment(employeeId, addDays(date, -1));
  const inWindow = (resolved: typeof current, workDate: string) => {
    if (!resolved.assignment || !resolved.times) return false;
    const window = shiftWindow(workDate, resolved.times, timeZone, 0);
    return now >= window.start && now <= window.end;
  };
  const scheduledNow = inWindow(previous, addDays(date, -1)) || inWindow(current, date);
  const assigned = Boolean(current.assignment || previous.assignment);
  if (!auth && !assigned) return 'Unscheduled';
  if (!auth && assigned && !scheduledNow) return 'Shift ended';
  return null;
}

export async function listExceptions(): Promise<unknown> {
  const exceptional = await ExceptionalCheckIn.find({}).sort({ createdAt: -1 }).limit(100);
  const corrections = await AttendanceCorrection.find({}).sort({ createdAt: -1 }).limit(100);
  const authorizations = await OperationalAuthorization.find({}).sort({ createdAt: -1 }).limit(100);
  const employeeIds = [...exceptional.map(row => row.employeeId), ...corrections.map(row => row.employeeId), ...authorizations.map(row => row.employeeId)];
  const employees = await Employee.find({ _id: { $in: employeeIds } });
  const names = new Map(employees.map(row => [String(row._id), { name: row.name, code: row.code }]));
  const sessions = await AttendanceSession.find({ _id: { $in: corrections.map(row => row.sessionId) } });
  const sessionById = new Map(sessions.map(row => [String(row._id), row]));
  const actors = await actorNames([
    ...exceptional.map(row => row.decidedBy),
    ...corrections.map(row => row.decidedBy),
    ...authorizations.map(row => row.createdBy),
    ...authorizations.map(row => row.revokedBy)
  ]);
  const pendingCount = exceptional.filter(row => row.status === 'pending').length
    + corrections.filter(row => row.status === 'pending').length
    + authorizations.filter(row => !row.revokedAt).length;
  return {
    pendingCount,
    exceptional: exceptional.map(row => ({
      id: String(row._id),
      employeeId: String(row.employeeId),
      employeeName: names.get(String(row.employeeId))?.name ?? null,
      employeeCode: names.get(String(row.employeeId))?.code ?? null,
      reason: row.reason,
      status: row.status,
      selfieAttachmentId: String(row.selfieAttachmentId),
      lat: row.lat ?? null,
      lng: row.lng ?? null,
      accuracy: row.accuracy ?? null,
      createdAt: row.createdAt ?? null,
      decidedBy: row.decidedBy ?? null,
      decidedByName: row.decidedBy ? actors.get(row.decidedBy) ?? row.decidedBy : null,
      decidedAt: row.decidedAt ?? null,
      sessionId: row.sessionId ? String(row.sessionId) : null
    })),
    corrections: await Promise.all(corrections.map(async row => {
      const session = sessionById.get(String(row.sessionId));
      return {
        id: String(row._id),
        sessionId: String(row.sessionId),
        employeeId: String(row.employeeId),
        employeeName: names.get(String(row.employeeId))?.name ?? null,
        employeeCode: names.get(String(row.employeeId))?.code ?? null,
        reason: row.reason,
        status: row.status,
        requestedCheckOutAt: row.requestedCheckOutAt,
        sessionDate: session?.date ?? null,
        currentCheckOutAt: session?.checkOutAt ?? null,
        previousHoursStatus: (row.previous?.hoursStatus as string | undefined) ?? session?.hoursStatus ?? null,
        createdAt: row.createdAt ?? null,
        decidedBy: row.decidedBy ?? null,
        decidedByName: row.decidedBy ? actors.get(row.decidedBy) ?? row.decidedBy : null,
        decidedAt: row.decidedAt ?? null,
        attachmentIds: (row.attachmentIds ?? []).map(id => String(id)),
        attachments: await intakeAttachmentMeta(row.attachmentIds)
      };
    })),
    authorizations: authorizations.map(row => ({
      id: String(row._id),
      employeeId: String(row.employeeId),
      employeeName: names.get(String(row.employeeId))?.name ?? null,
      employeeCode: names.get(String(row.employeeId))?.code ?? null,
      reason: row.reason,
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt ?? null,
      createdBy: row.createdBy,
      createdByName: actors.get(row.createdBy) ?? row.createdBy,
      revokedBy: row.revokedBy ?? null,
      revokedByName: row.revokedBy ? actors.get(row.revokedBy) ?? row.revokedBy : null
    }))
  };
}
