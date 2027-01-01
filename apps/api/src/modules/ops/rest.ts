import { Types, type ClientSession } from 'mongoose';
import { ACCOUNT, EXPENSE_ATTACHMENT_CATEGORY, ExpenseStatus, MAX_EXPENSE_RECEIPTS, MAX_WORKFORCE_ATTACHMENTS, SettlementStatus, TipStatus, WORKFORCE_ATTACHMENT_CATEGORY, partnerAmount } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { Attachment } from '../../core/files/attachment.model';
import { claimAttachment } from '../../core/files/media-claim';
import { intakeAttachmentMeta } from './services';
import { User } from '../access/models';
import { postJournal, profitForPeriod, trialBalance } from './ledger';
import { companyPolicies } from './master';
import { companyTimezone, civilDateInZone } from './timezone';
import { attendanceNow } from './attendance-clock';
import { departureFor, deriveDayStatus, isWorkingDay, punctualityFor, shiftWindow } from './attendance-rules';
import { assertCivilDate, assertDateRange, confirmedWorkedMinutes, daySessionSet, hoursStatusOf, sessionEndAt } from './attendance-day';
import { addDays, resolveAssignment } from './shifts';
import { notifyEmployee, notifyPermission } from '../notifications/business-events';
import { publishNotification } from '../notifications/publish';
import { cursorFilter, pageResult, type CursorPage } from '../../core/http/list-query';
import {
  Asset,
  AssetCategory,
  AssetMovement,
  AttendanceCorrection,
  AttendanceEvent,
  AttendanceSession,
  DailySummary,
  DriverLiveState,
  DriverOpenItem,
  DriverProfile,
  DriverSettlement,
  Employee,
  Expense,
  ExpenseCategory,
  FiscalPeriod,
  FleetVehicle,
  JournalLine,
  LeaveRequest,
  LocationHistory,
  Partner,
  ProfitShareStatement,
  RecurringExpense,
  ServiceJob,
  Supplier,
  Tip,
  VehicleIncident,
  VehicleMaintenance
} from './models';
import { ServiceStatus } from '@vsp/shared';

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}
async function today(): Promise<string> {
  return civilDateInZone(attendanceNow(), await companyTimezone());
}

async function employeeForUser(userId: string) {
  const user = await User.findById(userId);
  if (!user?.employeeId) throw AppError.notFound('No employee record is linked to this login');
  const employee = await Employee.findById(user.employeeId);
  if (!employee) throw AppError.notFound('No employee record is linked to this login');
  return employee;
}

export async function checkIn(userId: string, input: { lat?: number; lng?: number; accuracy?: number; selfieAttachmentId?: string }, session?: ClientSession): Promise<unknown> {
  const employee = await employeeForUser(userId);
  if (employee.employmentStatus !== 'active') throw new AppError('BUSINESS_RULE', 'This employee is not active');
  const rules = await companyPolicies();
  if (rules.requireGps && (input.lat == null || input.lng == null)) throw new AppError('VALIDATION', 'This company requires a GPS fix at check-in');
  if (rules.requireGps && input.accuracy == null) throw new AppError('VALIDATION', 'GPS accuracy is required for check-in');
  if (rules.requireGps && input.accuracy != null && input.accuracy > rules.maxGpsAccuracyMeters) throw new AppError('VALIDATION', 'GPS accuracy is too low for check-in');
  if (rules.requireSelfie && !input.selfieAttachmentId) throw new AppError('VALIDATION', 'A selfie is required at check-in.');
  if (input.selfieAttachmentId) {
    const selfieQuery = Attachment.findById(input.selfieAttachmentId);
    if (session) selfieQuery.session(session);
    const selfie = await selfieQuery;
    if (!selfie || selfie.uploadedBy !== userId || selfie.category !== 'selfie' || !selfie.mime.startsWith('image/')) {
      throw new AppError('VALIDATION', 'A selfie is required at check-in.');
    }
  }
  if (input.lat != null && (input.lat < -90 || input.lat > 90)) throw new AppError('VALIDATION', 'Latitude is out of range');
  if (input.lng != null && (input.lng < -180 || input.lng > 180)) throw new AppError('VALIDATION', 'Longitude is out of range');
  const openQuery = AttendanceSession.findOne({ employeeId: employee._id, open: true });
  if (session) openQuery.session(session);
  if (await openQuery) throw new AppError('BUSINESS_RULE', 'This employee already has an open attendance session');
  const now = attendanceNow();
  const timeZone = await companyTimezone();
  const resolved = await resolveCheckInWindow(String(employee._id), now, timeZone, rules.checkInOpensMinutesBefore, session);
  const leaveQuery = LeaveRequest.findOne({ employeeId: employee._id, status: 'approved', from: { $lte: resolved.date }, to: { $gte: resolved.date } });
  if (session) leaveQuery.session(session);
  if (await leaveQuery) throw new AppError('BUSINESS_RULE', 'Approved leave covers this work date. Request an exceptional check-in.');
  const overlapQuery = AttendanceSession.find({
    employeeId: employee._id,
    checkInAt: { $lte: now },
    checkOutAt: { $ne: null, $gte: now }
  });
  if (session) overlapQuery.session(session);
  if ((await overlapQuery).length) throw new AppError('BUSINESS_RULE', 'This check-in overlaps another attendance session');
  const incompleteSameDateQuery = AttendanceSession.findOne({
    employeeId: employee._id,
    date: resolved.date,
    open: false,
    lifecycle: { $in: ['auto_closed', 'force_closed'] },
    $or: [{ checkOutAt: null }, { checkOutAt: { $exists: false } }]
  });
  if (session) incompleteSameDateQuery.session(session);
  if (await incompleteSameDateQuery) {
    throw new AppError('BUSINESS_RULE', 'This work date already has an auto-closed or force-closed attendance session without checkout');
  }
  const scored = punctualityFor(now, resolved.window.start, resolved.times.graceMinutes);
  const snapshot = {
    name: resolved.times.name,
    startMinutes: resolved.times.startMinutes,
    endMinutes: resolved.times.endMinutes,
    graceMinutes: resolved.times.graceMinutes,
    scheduledStartAt: resolved.window.start,
    scheduledEndAt: resolved.window.end
  };
  let created;
  try {
    const rows = await AttendanceSession.create([{
      employeeId: employee._id,
      date: resolved.date,
      open: true,
      checkInAt: now,
      checkInLocation: input.lat != null && input.lng != null ? { type: 'Point', coordinates: [input.lng, input.lat] } : null,
      checkInAccuracy: input.accuracy ?? null,
      selfieAttachmentId: input.selfieAttachmentId ?? null,
      lateMinutes: scored.lateMinutes,
      result: scored.punctuality === 'late' ? 'late' : 'open',
      shiftId: resolved.shiftId,
      shiftSnapshot: snapshot,
      lifecycle: 'open',
      punctuality: scored.punctuality,
      departure: 'none',
      hoursStatus: 'unconfirmed',
      earlyMinutes: scored.earlyMinutes,
      scheduledEndAt: resolved.window.end
    }], session ? { session } : undefined);
    created = rows[0]!;
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('BUSINESS_RULE', 'This employee already has an open attendance session');
    throw err;
  }
  const profileQuery = DriverProfile.findOne({ employeeId: employee._id });
  if (session) profileQuery.session(session);
  const profile = await profileQuery;
  if (profile) {
    await DriverLiveState.updateOne(
      { driverId: profile._id },
      { $set: { attendanceSessionId: created._id, lastHeartbeatAt: now, onBreak: false } },
      { upsert: true, ...(session ? { session } : {}) }
    );
  }
  if (session) {
    await writeAudit(session, { action: 'attendance.check_in', entityType: 'attendance_session', entityId: String(created._id), after: { employeeId: String(employee._id), date: resolved.date, lateMinutes: scored.lateMinutes, punctuality: scored.punctuality } });
  }
  return { id: String(created._id), lateMinutes: scored.lateMinutes, date: resolved.date, punctuality: scored.punctuality, lifecycle: 'open', shiftSnapshot: snapshot };
}

async function resolveCheckInWindow(employeeId: string, now: Date, timeZone: string, opensBefore: number, session?: ClientSession) {
  const todayDate = civilDateInZone(now, timeZone);
  const dates = [addDays(todayDate, -1), todayDate];
  const matches: Array<{ date: string; shiftId: Types.ObjectId; times: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number }; window: { start: Date; end: Date; opens: Date } }> = [];
  let sawAssignment = false;
  let sawConflict = false;
  let afterEnd = false;
  let beforeWindow = false;
  for (const date of dates) {
    const resolved = await resolveAssignment(employeeId, date, session);
    if (resolved.conflict) sawConflict = true;
    if (!resolved.assignment || !resolved.times || !resolved.shift) continue;
    sawAssignment = true;
    if (!isWorkingDay(date, resolved.assignment.workingDays)) continue;
    const window = shiftWindow(date, resolved.times, timeZone, opensBefore);
    if (now > window.end) afterEnd = true;
    if (now < window.opens) beforeWindow = true;
    if (now >= window.opens && now <= window.end) {
      matches.push({ date, shiftId: resolved.shift._id, times: resolved.times, window });
    }
  }
  if (sawConflict) throw new AppError('BUSINESS_RULE', 'This employee has conflicting shift assignments');
  if (matches.length > 1) throw new AppError('BUSINESS_RULE', 'Check-in is ambiguous between two shift windows');
  if (matches.length === 1) return matches[0]!;
  if (!sawAssignment) throw new AppError('BUSINESS_RULE', 'No shift is assigned. Request an exceptional check-in.');
  if (afterEnd && !beforeWindow) throw new AppError('BUSINESS_RULE', 'The shift has ended. Request an exceptional check-in.');
  if (beforeWindow) throw new AppError('BUSINESS_RULE', 'Check-in is not open yet');
  throw new AppError('BUSINESS_RULE', 'No shift is assigned. Request an exceptional check-in.');
}

export async function checkOut(userId: string, session?: ClientSession): Promise<unknown> {
  const employee = await employeeForUser(userId);
  if (employee.employmentStatus !== 'active') throw new AppError('BUSINESS_RULE', 'This employee is not active');
  const openQuery = AttendanceSession.findOne({ employeeId: employee._id, open: true });
  if (session) openQuery.session(session);
  const open = await openQuery;
  if (!open) throw new AppError('BUSINESS_RULE', 'There is no open attendance session');
  const now = attendanceNow();
  const result = open.lateMinutes > 0 || open.result === 'late' || open.punctuality === 'late' ? 'late' : 'closed';
  const end = sessionEndAt(open, await companyTimezone());
  const departure = end ? departureFor(now, end) : { departure: 'on_time' as const, earlyLeaveMinutes: 0, extraMinutes: 0 };
  const workedMinutes = Math.max(0, Math.round((now.getTime() - open.checkInAt.getTime()) / 60_000));
  const updated = await AttendanceSession.findOneAndUpdate(
    { _id: open._id, open: true },
    { $set: { open: false, checkOutAt: now, result, lifecycle: 'closed', departure: departure.departure, earlyLeaveMinutes: departure.earlyLeaveMinutes, extraMinutes: departure.extraMinutes, workedMinutes, hoursStatus: 'confirmed' } },
    { new: true, ...(session ? { session } : {}) }
  );
  if (!updated) throw new AppError('BUSINESS_RULE', 'There is no open attendance session');
  if (session) {
    await writeAudit(session, { action: 'attendance.check_out', entityType: 'attendance_session', entityId: String(updated._id), before: { result: open.result, open: true }, after: { result, open: false, lateMinutes: updated.lateMinutes } });
  }
  return { id: String(updated._id), checkOutAt: updated.checkOutAt, lateMinutes: updated.lateMinutes, result: updated.result, departure: updated.departure, workedMinutes: updated.workedMinutes, hoursStatus: updated.hoursStatus };
}

export async function listAttendance(date?: string, page?: CursorPage, extra?: { from?: string; to?: string; employeeId?: string; hoursStatus?: string; shiftId?: string }): Promise<unknown[] | { items: unknown[]; nextCursor: string | null; hasMore: boolean }> {
  if (date) assertCivilDate(date);
  if (extra?.from || extra?.to) assertDateRange(extra.from, extra.to);
  const { combineFilters } = await import('../../core/http/list-query');
  const range = extra?.from && extra?.to ? { date: { $gte: extra.from, $lte: extra.to } } : date ? { date } : undefined;
  const filter = combineFilters(
    range,
    extra?.employeeId ? { employeeId: extra.employeeId } : undefined,
    extra?.hoursStatus ? { hoursStatus: extra.hoursStatus } : undefined,
    extra?.shiftId ? { shiftId: extra.shiftId } : undefined,
    cursorFilter(page?.cursor, 'checkInAt')
  );
  const rows = await AttendanceSession.find(filter).sort({ checkInAt: -1, _id: -1 }).limit(page?.paginated ? page.limit + 1 : 200);
  const paged = page?.paginated ? pageResult(rows, page.limit, 'checkInAt') : { items: rows, nextCursor: null, hasMore: false };
  const employees = await Employee.find({ _id: { $in: paged.items.map(row => row.employeeId) } });
  const names = new Map(employees.map(row => [String(row._id), { name: row.name, code: row.code, photoAttachmentId: row.photoAttachmentId }]));
  const mapped = paged.items.map(row => ({
    id: String(row._id),
    employeeId: String(row.employeeId),
    employeeName: names.get(String(row.employeeId))?.name ?? null,
    employeeCode: names.get(String(row.employeeId))?.code ?? null,
    photoAttachmentId: names.get(String(row.employeeId))?.photoAttachmentId ? String(names.get(String(row.employeeId))?.photoAttachmentId) : null,
    date: row.date,
    open: row.open,
    checkInAt: row.checkInAt,
    checkOutAt: row.checkOutAt,
    lateMinutes: row.lateMinutes,
    result: row.result,
    lifecycle: row.lifecycle ?? (row.open ? 'open' : 'closed'),
    punctuality: row.punctuality ?? (row.lateMinutes > 0 ? 'late' : 'on_time'),
    departure: row.departure ?? 'none',
    hoursStatus: row.hoursStatus ?? (row.checkOutAt ? 'confirmed' : 'unconfirmed'),
    earlyMinutes: row.earlyMinutes ?? 0,
    earlyLeaveMinutes: row.earlyLeaveMinutes ?? 0,
    extraMinutes: row.extraMinutes ?? 0,
    workedMinutes: hoursStatusOf(row) === 'confirmed' ? confirmedWorkedMinutes(row) : row.workedMinutes ?? null,
    selfieAttachmentId: row.selfieAttachmentId ? String(row.selfieAttachmentId) : null,
    shiftSnapshot: row.shiftSnapshot ?? null
  }));
  if (!page?.paginated) return mapped;
  return { items: mapped, nextCursor: paged.nextCursor, hasMore: paged.hasMore };
}

export async function getAttendance(id: string): Promise<unknown> {
  const row = await AttendanceSession.findById(id);
  if (!row) throw AppError.notFound();
  const employee = await Employee.findById(row.employeeId);
  const timeZone = await companyTimezone();
  const hoursStatus = hoursStatusOf(row);
  return {
    id: String(row._id),
    employeeId: String(row.employeeId),
    employeeName: employee?.name ?? null,
    employeeCode: employee?.code ?? null,
    photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null,
    date: row.date,
    open: row.open,
    checkInAt: row.checkInAt,
    checkOutAt: row.checkOutAt,
    lateMinutes: row.lateMinutes,
    result: row.result,
    lifecycle: row.lifecycle ?? (row.open ? 'open' : 'closed'),
    punctuality: row.punctuality ?? (row.lateMinutes > 0 ? 'late' : 'on_time'),
    departure: row.departure ?? 'none',
    hoursStatus,
    earlyMinutes: row.earlyMinutes ?? 0,
    earlyLeaveMinutes: row.earlyLeaveMinutes ?? 0,
    extraMinutes: row.extraMinutes ?? 0,
    workedMinutes: hoursStatus === 'confirmed' ? confirmedWorkedMinutes(row) : row.workedMinutes ?? null,
    selfieAttachmentId: row.selfieAttachmentId ? String(row.selfieAttachmentId) : null,
    checkInLocation: row.checkInLocation ?? null,
    checkInAccuracy: row.checkInAccuracy ?? null,
    shiftSnapshot: row.shiftSnapshot ?? null,
    scheduledEndAt: sessionEndAt(row, timeZone),
    closeReason: row.closeReason ?? null,
    timeZone,
    events: (await AttendanceEvent.find({ sessionId: row._id }).sort({ at: 1 })).map(event => ({
      id: String(event._id),
      type: event.type,
      at: event.at,
      actor: event.actor,
      payload: event.payload ?? {}
    }))
  };
}

export async function employeeAttendanceHistory(employeeId: string, from?: string, to?: string): Promise<unknown> {
  const timeZone = await companyTimezone();
  const now = attendanceNow();
  const today = civilDateInZone(now, timeZone);
  const monthStart = `${today.slice(0, 8)}01`;
  const rangeFrom = from ?? monthStart;
  const rangeTo = to ?? today;
  assertDateRange(rangeFrom, rangeTo);
  if (addDays(rangeFrom, 93) < rangeTo) throw new AppError('VALIDATION', 'History range cannot exceed 93 days');
  const employee = await Employee.findById(employeeId);
  if (!employee) throw AppError.notFound();
  const rules = await companyPolicies();
  const sessions = await AttendanceSession.find({ employeeId: employee._id, date: { $gte: addDays(rangeFrom, -1), $lte: rangeTo } }).sort({ checkInAt: 1 });
  const openSessions = await AttendanceSession.find({ employeeId: employee._id, open: true });
  const leaves = await LeaveRequest.find({ employeeId: employee._id, from: { $lte: rangeTo }, to: { $gte: rangeFrom } }).sort({ from: 1 });
  const corrections = await AttendanceCorrection.find({ employeeId: employee._id }).sort({ createdAt: -1 }).limit(200);
  const days = [];
  let present = 0;
  let late = 0;
  let absent = 0;
  let leaveDays = 0;
  let confirmedHours = 0;
  let unconfirmedHours = 0;
  for (let date = rangeFrom; date <= rangeTo; date = addDays(date, 1)) {
    const matched = daySessionSet({
      sessions,
      openSessions,
      employeeId: String(employee._id),
      workDate: date,
      today,
      now,
      timeZone
    });
    const session = matched.primary;
    const leave = leaves.some(row => row.status === 'approved' && row.from <= date && row.to >= date);
    const resolved = await resolveAssignment(String(employee._id), date);
    const workingDay = Boolean(resolved.assignment && isWorkingDay(date, resolved.assignment.workingDays));
    const window = resolved.times ? shiftWindow(date, resolved.times, timeZone, rules.checkInOpensMinutesBefore) : null;
    const dayStatus = deriveDayStatus({
      hasSession: Boolean(session),
      approvedLeave: leave,
      assigned: Boolean(resolved.assignment),
      conflict: resolved.conflict,
      workingDay,
      now,
      start: window?.start ?? null,
      end: window?.end ?? null
    });
    if (dayStatus === 'present') present += 1;
    if (dayStatus === 'absent') absent += 1;
    if (dayStatus === 'approved_leave') leaveDays += 1;
    if (matched.daySessions.some(row => (row.lateMinutes ?? 0) > 0) || (session?.lateMinutes ?? 0) > 0) late += 1;
    const confirmed = matched.daySessions.filter(row => hoursStatusOf(row) === 'confirmed');
    confirmedHours += confirmed.reduce((sum, row) => sum + confirmedWorkedMinutes(row), 0);
    if (matched.daySessions.some(row => hoursStatusOf(row) !== 'confirmed') || (session && hoursStatusOf(session) !== 'confirmed')) unconfirmedHours += 1;
    days.push({
      date,
      dayStatus,
      punctuality: session?.punctuality ?? null,
      shiftName: session?.shiftSnapshot?.name ?? resolved.times?.name ?? null,
      checkInAt: session?.checkInAt ?? null,
      checkOutAt: session?.checkOutAt ?? null,
      sessionId: session ? String(session._id) : null,
      hoursStatus: session ? hoursStatusOf(session) : null,
      workedMinutes: confirmed.length ? confirmed.reduce((sum, row) => sum + confirmedWorkedMinutes(row), 0) : null
    });
  }
  const rangeSessions = sessions.filter(row => row.date >= rangeFrom && row.date <= rangeTo);
  return {
    employee: { id: String(employee._id), name: employee.name, code: employee.code, employmentStatus: employee.employmentStatus, photoAttachmentId: employee.photoAttachmentId ? String(employee.photoAttachmentId) : null },
    from: rangeFrom,
    to: rangeTo,
    timeZone,
    totals: { present, late, absent, leave: leaveDays, confirmedHoursMinutes: confirmedHours, unconfirmedHours },
    days,
    sessions: rangeSessions.map(row => ({
      id: String(row._id),
      date: row.date,
      checkInAt: row.checkInAt,
      checkOutAt: row.checkOutAt,
      punctuality: row.punctuality,
      lifecycle: row.lifecycle,
      hoursStatus: hoursStatusOf(row),
      workedMinutes: hoursStatusOf(row) === 'confirmed' ? confirmedWorkedMinutes(row) : null,
      lateMinutes: row.lateMinutes,
      earlyMinutes: row.earlyMinutes ?? 0,
      shiftName: row.shiftSnapshot?.name ?? null
    })),
    leave: leaves.map(row => ({ id: String(row._id), type: row.type, from: row.from, to: row.to, reason: row.reason, status: row.status })),
    corrections: corrections.filter(row => rangeSessions.some(session => String(session._id) === String(row.sessionId))).map(row => ({
      id: String(row._id),
      sessionId: String(row.sessionId),
      status: row.status,
      reason: row.reason,
      requestedCheckOutAt: row.requestedCheckOutAt
    }))
  };
}

export async function driverShift(userId: string): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const now = attendanceNow();
  const timeZone = await companyTimezone();
  const date = civilDateInZone(now, timeZone);
  const rules = await companyPolicies();
  const current = await resolveAssignment(String(employee._id), date);
  const previous = await resolveAssignment(String(employee._id), addDays(date, -1));
  const open = await AttendanceSession.findOne({ employeeId: employee._id, open: true });
  return {
    date,
    timeZone,
    openSession: open ? { id: String(open._id), date: open.date, checkInAt: open.checkInAt, lifecycle: open.lifecycle, punctuality: open.punctuality, earlyMinutes: open.earlyMinutes ?? 0, lateMinutes: open.lateMinutes ?? 0, shiftSnapshot: open.shiftSnapshot } : null,
    current: current.assignment && current.times ? { ...current.times, workingDays: current.assignment.workingDays, window: shiftWindow(date, current.times, timeZone, rules.checkInOpensMinutesBefore) } : null,
    previousOvernight: previous.assignment && previous.times && previous.times.endMinutes <= previous.times.startMinutes ? { ...previous.times, workDate: addDays(date, -1) } : null,
    conflict: current.conflict || previous.conflict
  };
}

export async function driverAttendance(userId: string): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const timeZone = await companyTimezone();
  const rows = await AttendanceSession.find({ employeeId: employee._id }).sort({ checkInAt: -1 }).limit(60);
  return rows.map(row => ({
    id: String(row._id),
    date: row.date,
    open: row.open,
    checkInAt: row.checkInAt,
    checkOutAt: row.checkOutAt,
    lateMinutes: row.lateMinutes,
    earlyMinutes: row.earlyMinutes ?? 0,
    lifecycle: row.lifecycle,
    punctuality: row.punctuality,
    hoursStatus: row.hoursStatus,
    workedMinutes: row.workedMinutes ?? null,
    shiftSnapshot: row.shiftSnapshot ?? null,
    timeZone
  }));
}

export async function attendanceSummary(date?: string, filter?: { shiftId?: string; status?: string }): Promise<unknown> {
  const timeZone = await companyTimezone();
  const now = attendanceNow();
  if (date) assertCivilDate(date);
  const workDate = date ?? civilDateInZone(now, timeZone);
  const rules = await companyPolicies();
  const employees = await Employee.find({ employmentStatus: 'active' });
  const sessions = await AttendanceSession.find({ date: { $in: [addDays(workDate, -1), workDate] } });
  const today = civilDateInZone(now, timeZone);
  const openSessions = await AttendanceSession.find({ open: true });
  const leaves = await LeaveRequest.find({ status: 'approved', from: { $lte: workDate }, to: { $gte: workDate } });
  const leaveSet = new Set(leaves.map(row => String(row.employeeId)));
  const counts: Record<string, number> = { present: 0, approved_leave: 0, unassigned: 0, day_off: 0, not_started: 0, not_checked_in: 0, absent: 0, late: 0, missing_checkout: 0, early: 0, on_time: 0, open_from_previous_day: 0, unconfirmed_hours: 0 };
  const rows = [];
  for (const employee of employees) {
    const matched = daySessionSet({
      sessions,
      openSessions,
      employeeId: String(employee._id),
      workDate,
      today,
      now,
      timeZone
    });
    const session = matched.primary;
    const resolved = await resolveAssignment(String(employee._id), workDate);
    const shiftId = resolved.shift?._id ? String(resolved.shift._id) : session?.shiftId ? String(session.shiftId) : null;
    if (filter?.shiftId && shiftId !== filter.shiftId) continue;
    const workingDay = Boolean(resolved.assignment && isWorkingDay(workDate, resolved.assignment.workingDays));
    const window = resolved.times ? shiftWindow(workDate, resolved.times, timeZone, rules.checkInOpensMinutesBefore) : null;
    const status = deriveDayStatus({
      hasSession: Boolean(session),
      approvedLeave: leaveSet.has(String(employee._id)),
      assigned: Boolean(resolved.assignment),
      conflict: resolved.conflict,
      workingDay,
      now,
      start: window?.start ?? null,
      end: window?.end ?? null
    });
    counts[status] = (counts[status] ?? 0) + 1;
    const late = matched.daySessions.some(row => row.punctuality === 'late' || (row.lateMinutes ?? 0) > 0) || session?.punctuality === 'late' || (session?.lateMinutes ?? 0) > 0;
    const missing = matched.daySessions.some(row => row.lifecycle === 'missing_checkout') || session?.lifecycle === 'missing_checkout' || matched.leftoverOpen?.lifecycle === 'missing_checkout';
    const unconfirmed = matched.daySessions.some(row => hoursStatusOf(row) !== 'confirmed') || Boolean(session && hoursStatusOf(session) !== 'confirmed') || Boolean(matched.leftoverOpen);
    if (late) counts.late = (counts.late ?? 0) + 1;
    if (missing) counts.missing_checkout = (counts.missing_checkout ?? 0) + 1;
    if (session?.punctuality === 'early') counts.early = (counts.early ?? 0) + 1;
    if (session && (session.punctuality === 'on_time' || session.punctuality === 'early')) counts.on_time = (counts.on_time ?? 0) + 1;
    if (matched.leftoverOpen || matched.continuation) counts.open_from_previous_day = (counts.open_from_previous_day ?? 0) + 1;
    if (unconfirmed) counts.unconfirmed_hours = (counts.unconfirmed_hours ?? 0) + 1;
    const confirmedSessions = matched.daySessions.filter(row => hoursStatusOf(row) === 'confirmed');
    const workedMinutes = confirmedSessions.length ? confirmedSessions.reduce((sum, row) => sum + confirmedWorkedMinutes(row), 0) : session && hoursStatusOf(session) === 'confirmed' ? confirmedWorkedMinutes(session) : null;
    const flags = [
      late ? 'late' : null,
      missing ? 'missing_checkout' : null,
      matched.leftoverOpen || matched.continuation ? 'open_from_previous_day' : null,
      unconfirmed ? 'unconfirmed_hours' : null
    ].filter((flag): flag is string => Boolean(flag));
    rows.push({
      employeeId: String(employee._id),
      employeeName: employee.name,
      employeeCode: employee.code,
      photoAttachmentId: employee.photoAttachmentId ? String(employee.photoAttachmentId) : null,
      dayStatus: status,
      punctuality: session?.punctuality ?? null,
      lifecycle: session?.lifecycle ?? matched.leftoverOpen?.lifecycle ?? null,
      lateMinutes: session?.lateMinutes ?? 0,
      earlyMinutes: session?.earlyMinutes ?? 0,
      hoursStatus: session ? hoursStatusOf(session) : matched.leftoverOpen ? hoursStatusOf(matched.leftoverOpen) : null,
      workedMinutes,
      checkInAt: session?.checkInAt ?? null,
      checkOutAt: session?.checkOutAt ?? null,
      expectedStartAt: session?.shiftSnapshot?.scheduledStartAt ?? window?.start ?? null,
      expectedEndAt: session?.shiftSnapshot?.scheduledEndAt ?? window?.end ?? null,
      sessionId: session ? String(session._id) : matched.leftoverOpen ? String(matched.leftoverOpen._id) : null,
      openFromPreviousDay: Boolean(matched.leftoverOpen || matched.continuation),
      shiftId,
      shiftName: session?.shiftSnapshot?.name ?? resolved.times?.name ?? null,
      verified: Boolean(session?.selfieAttachmentId),
      flags
    });
  }
  const status = filter?.status;
  const visible = status ? rows.filter(row => row.dayStatus === status || row.punctuality === status || row.flags.includes(status)) : rows;
  const scheduled = rows.length - (counts.unassigned ?? 0) - (counts.day_off ?? 0) - (counts.approved_leave ?? 0);
  return { date: workDate, timeZone, counts, scheduled, employeeCount: rows.length, rows: visible };
}

async function claimWorkforceFiles(session: ClientSession, who: string, ids: string[], ownerType: 'leave' | 'correction', ownerId: string): Promise<void> {
  if (ids.length > MAX_WORKFORCE_ATTACHMENTS) throw new AppError('VALIDATION', 'A leave or correction request can have at most 2 attachments');
  if (new Set(ids).size !== ids.length) throw new AppError('VALIDATION', 'Attachments cannot include the same file twice');
  for (const attachmentId of ids) {
    await claimAttachment(session, { attachmentId, uploadedBy: who, category: WORKFORCE_ATTACHMENT_CATEGORY, ownerType, ownerId });
  }
}

export async function requestLeave(userId: string, input: { type: string; from: string; to: string; reason?: string; attachmentIds?: string[] }): Promise<unknown> {
  const employee = await employeeForUser(userId);
  assertCivilDate(input.from, 'from');
  assertCivilDate(input.to, 'to');
  if (input.from > input.to) throw new AppError('VALIDATION', 'from cannot be after to');
  const overlap = await LeaveRequest.findOne({
    employeeId: employee._id,
    status: { $in: ['pending', 'approved'] },
    from: { $lte: input.to },
    to: { $gte: input.from }
  });
  if (overlap) throw new AppError('BUSINESS_RULE', 'This leave overlaps an existing pending or approved request');
  const attachmentIds = input.attachmentIds ?? [];
  return withTransaction(async session => {
    const [created] = await LeaveRequest.create([{ employeeId: employee._id, type: input.type, from: input.from, to: input.to, reason: input.reason ?? null, status: 'pending', attachmentIds: [] }], { session });
    if (!created) throw new AppError('VALIDATION', 'The leave request could not be saved');
    await claimWorkforceFiles(session, userId, attachmentIds, 'leave', String(created._id));
    if (attachmentIds.length) await LeaveRequest.updateOne({ _id: created._id }, { $set: { attachmentIds } }, { session });
    await notifyPermission(session, 'attendance.decide', {
      type: 'leave.requested',
      dedupKey: `leave:${String(created._id)}:requested`,
      actorId: userId,
      title: 'Leave request',
      body: `${employee.name} asked for ${input.type} leave from ${input.from} to ${input.to}.`,
      destination: { kind: 'attendance_approvals' },
      subjectKey: `leave:${String(created._id)}`
    });
    return { id: String(created._id), status: 'pending', attachmentIds };
  });
}

export async function listMyLeave(userId: string): Promise<unknown[]> {
  const employee = await employeeForUser(userId);
  const rows = await LeaveRequest.find({ employeeId: employee._id }).sort({ createdAt: -1 }).limit(100);
  return Promise.all(rows.map(async row => ({
    id: String(row._id),
    type: row.type,
    from: row.from,
    to: row.to,
    reason: row.reason,
    status: row.status,
    createdAt: row.createdAt ?? null,
    decidedAt: row.decidedAt ?? null,
    attachmentIds: (row.attachmentIds ?? []).map(id => String(id)),
    attachments: await intakeAttachmentMeta(row.attachmentIds)
  })));
}

export async function decideLeave(id: string, status: 'approved' | 'rejected', actor?: string): Promise<unknown> {
  return withTransaction(async session => {
    const row = await LeaveRequest.findOneAndUpdate(
      { _id: id, status: 'pending' },
      { $set: { status, decidedBy: actor ?? null, decidedAt: attendanceNow() } },
      { new: true, session }
    );
    if (!row) throw new AppError('INVALID_TRANSITION', 'This leave request is not pending');
    await notifyEmployee(session, row.employeeId, {
      type: 'leave.decided',
      dedupKey: `leave:${id}:decided`,
      actorId: actor,
      title: status === 'approved' ? 'Leave approved' : 'Leave rejected',
      body: `Your leave from ${row.from} to ${row.to} was ${status}.`,
      destination: { kind: 'my_leave' }
    });
    return { id, status, decidedBy: row.decidedBy ?? null, decidedAt: row.decidedAt ?? null };
  });
}

export { heartbeat, ingestHeartbeats, presence, locationHistory, trackingState } from './tracking';

export async function purgeOldLocations(): Promise<number> {
  const rules = await companyPolicies();
  const cutoff = new Date(Date.now() - rules.locationRetentionDays * 24 * 60 * 60 * 1000);
  const result = await LocationHistory.deleteMany({ recordedAt: { $lt: cutoff } });
  return result.deletedCount ?? 0;
}

export async function createExpenseCategory(name: string, ledgerCode: string): Promise<unknown> {
  const created = await ExpenseCategory.create({ name, ledgerCode, active: true });
  return { id: String(created._id), name, ledgerCode };
}

function canReviewExpenses(permissions: Set<string>): boolean {
  return permissions.has('expenses.approve') || permissions.has('expenses.post');
}

async function publicExpense(row: { _id: unknown; number: string; amountMinor: number; description: string; status: string; date: string; submittedBy?: string | null; receiptAttachmentIds?: Types.ObjectId[] }) {
  return {
    id: String(row._id),
    number: row.number,
    amountMinor: row.amountMinor,
    description: row.description,
    status: row.status,
    date: row.date,
    submittedBy: row.submittedBy ?? null,
    receiptAttachmentIds: (row.receiptAttachmentIds ?? []).map(id => String(id)),
    receipts: await intakeAttachmentMeta(row.receiptAttachmentIds)
  };
}

export async function submitExpense(who: string, input: { categoryId: string; amountMinor: number; description: string; serviceId?: string; paidBy?: string; receiptAttachmentIds?: string[] }): Promise<unknown> {
  const receiptIds = input.receiptAttachmentIds ?? [];
  if (receiptIds.length > MAX_EXPENSE_RECEIPTS) throw new AppError('VALIDATION', 'An expense can have at most 6 receipts');
  if (new Set(receiptIds).size !== receiptIds.length) throw new AppError('VALIDATION', 'Receipts cannot include the same file twice');
  const number = formatReference('EXP', await nextSeq(companyId(), 'expense'));
  return withTransaction(async session => {
    const [created] = await Expense.create([{
      number,
      categoryId: input.categoryId,
      amountMinor: input.amountMinor,
      date: await today(),
      paidBy: input.paidBy ?? 'company_cash',
      description: input.description,
      serviceId: input.serviceId ?? null,
      status: ExpenseStatus.Submitted,
      submittedBy: who,
      receiptAttachmentIds: []
    }], { session });
    if (!created) throw new AppError('VALIDATION', 'The expense could not be saved');
    for (const receiptId of receiptIds) {
      await claimAttachment(session, {
        attachmentId: receiptId,
        uploadedBy: who,
        category: EXPENSE_ATTACHMENT_CATEGORY,
        ownerType: 'expense',
        ownerId: String(created._id)
      });
    }
    if (receiptIds.length) {
      await Expense.updateOne({ _id: created._id }, { $set: { receiptAttachmentIds: receiptIds } }, { session });
    }
    await notifyPermission(session, 'expenses.approve', {
      type: 'expense.submitted',
      dedupKey: `expense:${String(created._id)}:submitted`,
      actorId: who,
      title: 'Expense waiting for approval',
      body: `${number}: ${input.description}`,
      destination: { kind: 'expense', id: String(created._id) },
      subjectKey: `expense:${String(created._id)}`
    });
    return { id: String(created._id), number, status: created.status, receiptAttachmentIds: receiptIds };
  });
}

export async function listExpenses(who: string, permissions: Set<string>, supportReadOnly = false): Promise<unknown[]> {
  const filter = supportReadOnly || canReviewExpenses(permissions) ? {} : { submittedBy: who };
  const rows = await Expense.find(filter).sort({ createdAt: -1 }).limit(100);
  return Promise.all(rows.map(row => publicExpense(row)));
}

export async function getExpense(who: string, permissions: Set<string>, id: string, supportReadOnly = false): Promise<unknown> {
  const row = await Expense.findById(id);
  if (!row) throw AppError.notFound();
  if (!supportReadOnly && !canReviewExpenses(permissions) && row.submittedBy !== who) throw AppError.notFound();
  return publicExpense(row);
}

export async function approveExpense(who: string, id: string): Promise<unknown> {
  return withTransaction(async session => {
    const current = await Expense.findById(id).session(session);
    if (!current || current.status !== ExpenseStatus.Submitted) throw new AppError('INVALID_TRANSITION', 'Only a submitted expense can be approved');
    if (current.submittedBy && current.submittedBy === who) throw AppError.forbidden('You cannot approve your own expense');
    const expense = await Expense.findOneAndUpdate({ _id: id, status: ExpenseStatus.Submitted }, { $set: { status: ExpenseStatus.Approved } }, { session, new: true });
    if (!expense) throw new AppError('INVALID_TRANSITION', 'Only a submitted expense can be approved');
    if (expense.submittedBy) {
      await publishNotification(session, {
        type: 'expense.approved',
        dedupKey: `expense:${id}:approved`,
        userIds: [expense.submittedBy],
        actorId: who,
        title: 'Expense approved',
        body: `${expense.number} was approved.`,
        destination: { kind: 'expense', id }
      });
    }
    await notifyPermission(session, 'expenses.post', {
      type: 'expense.ready_to_post',
      dedupKey: `expense:${id}:ready_to_post`,
      actorId: who,
      title: 'Expense ready to post',
      body: `${expense.number} is approved and ready to post.`,
      destination: { kind: 'expense', id },
      subjectKey: `expense:${id}`
    });
    return { id, status: expense.status };
  });
}

export async function postExpense(who: string, id: string): Promise<unknown> {
  return withTransaction(async session => {
    const expense = await Expense.findOneAndUpdate({ _id: id, status: ExpenseStatus.Approved }, { $set: { status: ExpenseStatus.Posted } }, { session, new: true });
    if (!expense) throw new AppError('INVALID_TRANSITION', 'Only an approved expense can be posted');
    const category = await ExpenseCategory.findById(expense.categoryId).session(session);
    const journal = await postJournal(session, {
      postingKey: `expense:${id}:post`,
      date: expense.date,
      module: 'expenses',
      sourceType: 'expense',
      sourceId: id,
      description: expense.description,
      postedBy: who,
      lines: [
        { accountCode: category?.ledgerCode ?? ACCOUNT.otherExpense, direction: 'debit', amountMinor: expense.amountMinor },
        { accountCode: expense.paidBy === 'supplier_credit' ? ACCOUNT.accountsPayable : ACCOUNT.cash, direction: 'credit', amountMinor: expense.amountMinor }
      ]
    });
    await Expense.updateOne({ _id: expense._id }, { $set: { journalId: journal.id } }, { session });
    return { id, journalId: journal.id };
  });
}

export async function createSupplier(name: string, phone?: string): Promise<unknown> {
  const created = await Supplier.create({ name, phone: phone ?? null, active: true });
  return { id: String(created._id), name };
}

export async function listSuppliers(): Promise<unknown[]> {
  return (await Supplier.find({ active: true }).limit(100)).map(row => ({ id: String(row._id), name: row.name, phone: row.phone }));
}

export async function createSettlement(who: string, driverId: string, openItemIds: string[]): Promise<unknown> {
  return withTransaction(async session => {
    let companyOwes = 0;
    let driverOwes = 0;
    const lines: { openItemId: string; appliedMinor: number }[] = [];
    for (const id of openItemIds) {
      const item = await DriverOpenItem.findById(id).session(session);
      if (!item || String(item.driverId) !== driverId || item.status !== 'open') throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item is not available');
      const apply = item.amountMinor - item.settledMinor - item.reservedMinor;
      if (apply <= 0) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item has nothing left to settle');
      const reserved = await DriverOpenItem.findOneAndUpdate(
        { _id: item._id, status: 'open', $expr: { $lte: [{ $add: ['$settledMinor', '$reservedMinor', apply] }, '$amountMinor'] } },
        { $inc: { reservedMinor: apply } },
        { session, new: true }
      );
      if (!reserved) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item was reserved by another settlement');
      lines.push({ openItemId: id, appliedMinor: apply });
      if (item.direction === 'company_owes') companyOwes += apply;
      else driverOwes += apply;
    }
    const net = companyOwes - driverOwes;
    const number = formatReference('SET', await nextSeq(companyId(), 'settlement'));
    const created = await DriverSettlement.create(
      [{ number, type: net >= 0 ? 'payout' : 'cash_handover', driverId, lines, netMinor: Math.abs(net), direction: net >= 0 ? 'pay_driver' : 'collect_cash', status: SettlementStatus.PendingApproval, version: 0, submittedBy: who }] as any,
      { session, ordered: true }
    );
    return { id: String((created[0] as { _id: unknown })._id), number, netMinor: Math.abs(net), direction: net >= 0 ? 'pay_driver' : 'collect_cash', status: SettlementStatus.PendingApproval };
  });
}

export async function decideSettlement(who: string, id: string, decision: 'approved' | 'rejected'): Promise<unknown> {
  return withTransaction(async session => {
    const settlement = await DriverSettlement.findById(id).session(session);
    if (!settlement || settlement.status !== SettlementStatus.PendingApproval) throw new AppError('INVALID_TRANSITION', 'This settlement is not awaiting approval');
    if (settlement.submittedBy && settlement.submittedBy === who) throw AppError.forbidden('You cannot approve your own settlement');
    if (decision === 'rejected') {
      for (const line of settlement.lines) await DriverOpenItem.updateOne({ _id: line.openItemId }, { $inc: { reservedMinor: -line.appliedMinor } }, { session });
      await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { status: SettlementStatus.Rejected } }, { session });
      return { id, status: SettlementStatus.Rejected };
    }
    await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { status: SettlementStatus.Approved } }, { session });
    return { id, status: SettlementStatus.Approved };
  });
}

export async function postSettlement(who: string, id: string): Promise<unknown> {
  return withTransaction(async (session: ClientSession) => {
    const settlement = await DriverSettlement.findOneAndUpdate({ _id: id, status: SettlementStatus.Approved }, { $set: { status: SettlementStatus.Posted } }, { session, new: true });
    if (!settlement) throw new AppError('INVALID_TRANSITION', 'Only an approved settlement can be posted');
    const payoutLines: { accountCode: string; direction: 'debit' | 'credit'; amountMinor: number; partyType: 'driver'; partyId: string }[] = [];
    if (settlement.direction === 'pay_driver') {
      let commissionMinor = 0;
      let tipMinor = 0;
      let otherMinor = 0;
      for (const line of settlement.lines) {
        const item = await DriverOpenItem.findById(line.openItemId).session(session);
        if (!item) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item is not available');
        if (item.kind === 'tip_payable') tipMinor += line.appliedMinor;
        else if (item.kind === 'commission') commissionMinor += line.appliedMinor;
        else otherMinor += line.appliedMinor;
      }
      if (commissionMinor > 0) payoutLines.push({ accountCode: ACCOUNT.commissionPayable, direction: 'debit', amountMinor: commissionMinor, partyType: 'driver', partyId: String(settlement.driverId) });
      if (tipMinor > 0) payoutLines.push({ accountCode: ACCOUNT.tipsPayable, direction: 'debit', amountMinor: tipMinor, partyType: 'driver', partyId: String(settlement.driverId) });
      if (otherMinor > 0) payoutLines.push({ accountCode: ACCOUNT.commissionPayable, direction: 'debit', amountMinor: otherMinor, partyType: 'driver', partyId: String(settlement.driverId) });
      payoutLines.push({ accountCode: ACCOUNT.cash, direction: 'credit', amountMinor: settlement.netMinor, partyType: 'driver', partyId: String(settlement.driverId) });
    } else {
      payoutLines.push(
        { accountCode: ACCOUNT.cash, direction: 'debit', amountMinor: settlement.netMinor, partyType: 'driver', partyId: String(settlement.driverId) },
        { accountCode: ACCOUNT.driverClearing, direction: 'credit', amountMinor: settlement.netMinor, partyType: 'driver', partyId: String(settlement.driverId) }
      );
    }
    const journal = await postJournal(session, {
      postingKey: `settlement:${id}:post`,
      date: await today(),
      module: 'settlements',
      sourceType: 'settlement',
      sourceId: id,
      description: `Settlement ${settlement.number}`,
      postedBy: who,
      lines: payoutLines
    });
    for (const line of settlement.lines) {
      const item = await DriverOpenItem.findOneAndUpdate({ _id: line.openItemId, reservedMinor: { $gte: line.appliedMinor } }, { $inc: { reservedMinor: -line.appliedMinor, settledMinor: line.appliedMinor } }, { session, new: true });
      if (!item) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'A reserved item could not be settled');
      if (item.settledMinor >= item.amountMinor) await DriverOpenItem.updateOne({ _id: item._id }, { $set: { status: 'settled' } }, { session });
      if (item.kind === 'tip_payable') await Tip.updateOne({ _id: item.sourceId }, { $set: { status: TipStatus.Paid } }, { session });
    }
    await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { journalId: journal.id } }, { session });
    await writeAudit(session, { action: 'settlement.post', entityType: 'driver_settlement', entityId: id, after: { journalId: journal.id } });
    return { id, journalId: journal.id, status: SettlementStatus.Posted };
  });
}

export async function driverAccount(driverId: string): Promise<unknown> {
  const items = await DriverOpenItem.find({ driverId }).sort({ date: -1 }).limit(200);
  const open = items.filter(item => item.status === 'open');
  const companyOwes = open.filter(item => item.direction === 'company_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor - item.reservedMinor, 0);
  const driverOwes = open.filter(item => item.direction === 'driver_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor - item.reservedMinor, 0);
  return { driverId, companyOwesMinor: companyOwes, driverOwesMinor: driverOwes, netMinor: companyOwes - driverOwes, items: items.map(item => ({ id: String(item._id), kind: item.kind, direction: item.direction, amountMinor: item.amountMinor, settledMinor: item.settledMinor, reservedMinor: item.reservedMinor, status: item.status })) };
}

export async function createPartner(name: string, basisPoints = 200): Promise<unknown> {
  const created = await Partner.create({ name, basisPoints, carriedLossMinor: 0, active: true });
  return { id: String(created._id), name, basisPoints, basis: 'operating_profit' };
}

export async function listPartners(): Promise<unknown[]> {
  return (await Partner.find({}).limit(100)).map(row => ({ id: String(row._id), name: row.name, basisPoints: row.basisPoints, carriedLossMinor: row.carriedLossMinor }));
}

export async function getPartner(id: string): Promise<unknown> {
  const row = await Partner.findById(id);
  if (!row) throw AppError.notFound();
  return { id: String(row._id), name: row.name, basisPoints: row.basisPoints, carriedLossMinor: row.carriedLossMinor, active: row.active };
}

export async function updatePartner(id: string, input: { name?: string; basisPoints?: number }): Promise<unknown> {
  const row = await Partner.findById(id);
  if (!row) throw AppError.notFound();
  if (input.name !== undefined) row.name = input.name.trim();
  if (input.basisPoints !== undefined) row.basisPoints = input.basisPoints;
  await row.save();
  return getPartner(id);
}

export async function draftPartnerStatement(partnerId: string, period: string): Promise<unknown> {
  const partner = await Partner.findById(partnerId);
  if (!partner) throw AppError.notFound();
  const fiscal = await FiscalPeriod.findOne({ period });
  if (!fiscal || fiscal.status !== 'locked') throw new AppError('PERIOD_NOT_LOCKED', 'A partner statement can be drafted only for a locked period');
  const profit = await profitForPeriod(period);
  const share = partnerAmount(profit.profitMinor, partner.carriedLossMinor, partner.basisPoints);
  const existing = await ProfitShareStatement.findOne({ partnerId, period });
  if (existing) return { id: String(existing._id), amountMinor: existing.amountMinor, baseMinor: existing.baseMinor, inputs: existing.inputs, status: existing.status };
  const created = await ProfitShareStatement.create({ partnerId, period, inputs: { ...profit, ...share, basis: 'operating_profit' }, baseMinor: share.baseMinor, amountMinor: share.amountMinor, status: 'draft' });
  await Partner.updateOne({ _id: partner._id }, { $set: { carriedLossMinor: share.carriedForwardMinor } });
  return { id: String(created._id), ...share, status: 'draft' };
}

export async function payPartnerStatement(who: string, id: string): Promise<unknown> {
  return withTransaction(async session => {
    const statement = await ProfitShareStatement.findById(id).session(session);
    if (!statement || statement.status === 'paid' || statement.amountMinor <= 0) throw new AppError('BUSINESS_RULE', 'This statement cannot be paid');
    await postJournal(session, {
      postingKey: `partner:${id}:accrue`,
      date: await today(),
      module: 'partners',
      sourceType: 'profit_share',
      sourceId: id,
      description: `Partner share ${statement.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.partnerDistribution, direction: 'debit', amountMinor: statement.amountMinor, partyType: 'partner', partyId: String(statement.partnerId) },
        { accountCode: ACCOUNT.partnerPayable, direction: 'credit', amountMinor: statement.amountMinor, partyType: 'partner', partyId: String(statement.partnerId) }
      ]
    });
    const payment = await postJournal(session, {
      postingKey: `partner:${id}:pay`,
      date: await today(),
      module: 'partners',
      sourceType: 'profit_share',
      sourceId: id,
      description: `Partner payment ${statement.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.partnerPayable, direction: 'debit', amountMinor: statement.amountMinor },
        { accountCode: ACCOUNT.cash, direction: 'credit', amountMinor: statement.amountMinor }
      ]
    });
    await ProfitShareStatement.updateOne({ _id: statement._id }, { $set: { status: 'paid', journalId: payment.id } }, { session });
    return { id, journalId: payment.id };
  });
}

export async function createAsset(input: { categoryName: string; tag: string; name: string }): Promise<unknown> {
  let category = await AssetCategory.findOne({ name: input.categoryName });
  if (!category) category = await AssetCategory.create({ name: input.categoryName, trackingMode: 'serialised' });
  const created = await Asset.create({ categoryId: category._id, tag: input.tag, name: input.name, quantity: 1, status: 'in_store', version: 0 });
  return { id: String(created._id), tag: created.tag };
}

export async function moveAsset(who: string, assetId: string, version: number, input: { type: string; toHolder?: string; reason?: string }): Promise<unknown> {
  return withTransaction(async session => {
    const asset = await Asset.findById(assetId).session(session);
    if (!asset || asset.version !== version) throw new AppError('STALE_VERSION', 'The asset changed');
    const status = input.type === 'dispose' ? 'disposed' : 'assigned';
    const updated = await Asset.findOneAndUpdate({ _id: asset._id, version }, { $set: { status, holderId: input.type === 'dispose' ? null : input.toHolder ?? null }, $inc: { version: 1 } }, { session });
    if (!updated) throw new AppError('CONFLICT', 'The asset changed');
    await AssetMovement.create([{ assetId: asset._id, type: input.type, fromHolder: asset.holderId, toHolder: input.toHolder ?? null, quantity: 1, reason: input.reason ?? null, actorId: who, at: new Date() }] as any, { session, ordered: true });
    await writeAudit(session, { action: 'asset.move', entityType: 'asset', entityId: assetId, after: input });
    return { id: assetId, status };
  });
}

export async function listAssets(): Promise<unknown[]> {
  return (await Asset.find({}).limit(200)).map(row => ({ id: String(row._id), tag: row.tag, name: row.name, status: row.status, holderId: row.holderId, version: row.version, photoAttachmentId: row.photoAttachmentId ? String(row.photoAttachmentId) : null }));
}

export async function getAsset(id: string): Promise<unknown> {
  const row = await Asset.findById(id);
  if (!row) throw AppError.notFound();
  return { id: String(row._id), tag: row.tag, name: row.name, status: row.status, holderId: row.holderId, version: row.version, photoAttachmentId: row.photoAttachmentId ? String(row.photoAttachmentId) : null };
}

export async function updateAsset(id: string, input: { tag?: string; name?: string }): Promise<unknown> {
  const row = await Asset.findById(id);
  if (!row) throw AppError.notFound();
  if (input.tag !== undefined) row.tag = input.tag.trim();
  if (input.name !== undefined) row.name = input.name.trim();
  try {
    await row.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'That asset tag is already in use');
    throw err;
  }
  return getAsset(id);
}

export async function addIncident(input: { vehicleId: string; description: string; severity?: string; occurredAt?: string }): Promise<unknown> {
  return withTransaction(async session => {
    const vehicle = await FleetVehicle.findById(input.vehicleId).session(session);
    if (!vehicle) throw AppError.notFound();
    const [created] = await VehicleIncident.create(
      [{
        vehicleId: input.vehicleId,
        description: input.description.trim(),
        severity: input.severity ?? 'low',
        occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date()
      }] as any,
      { session, ordered: true }
    );
    if (!created) throw new AppError('VALIDATION', 'The incident could not be saved');
    await notifyPermission(session, 'fleet.manage', {
      type: 'vehicle.incident',
      dedupKey: `incident:${String(created._id)}`,
      actorId: requireTenantContext().actor.id,
      title: 'Vehicle incident',
      body: `${vehicle.registration}: ${input.description.trim()}`,
      destination: { kind: 'vehicle', id: input.vehicleId }
    });
    return { id: String(created._id), severity: created.severity };
  });
}

export async function listIncidents(vehicleId: string): Promise<unknown[]> {
  const rows = await VehicleIncident.find({ vehicleId }).sort({ occurredAt: -1 }).limit(100);
  return rows.map(row => ({ id: String(row._id), description: row.description, severity: row.severity, occurredAt: row.occurredAt }));
}

export async function createRecurringExpense(input: { categoryId: string; amountMinor: number; description: string; dayOfMonth: number }): Promise<unknown> {
  if (!(await ExpenseCategory.findById(input.categoryId))) throw AppError.notFound();
  const created = await RecurringExpense.create({ ...input, active: true });
  return { id: String(created._id) };
}

export async function listRecurringExpenses(): Promise<unknown[]> {
  const rows = await RecurringExpense.find({ active: true }).limit(100);
  return rows.map(row => ({ id: String(row._id), description: row.description, amountMinor: row.amountMinor, dayOfMonth: row.dayOfMonth }));
}

/** Create this month's expense once for each recurring definition whose day has arrived. */
export async function generateDueRecurringExpenses(): Promise<number> {
  const day = new Date().getUTCDate();
  const month = new Date().toISOString().slice(0, 7);
  const due = await RecurringExpense.find({ active: true, dayOfMonth: { $lte: day } }).limit(200);
  let created = 0;
  for (const item of due) {
    const marker = `recurring:${String(item._id)}:${month}`;
    const existing = await Expense.findOne({ description: marker });
    if (existing) continue;
    await Expense.create({
      number: formatReference('EXP', await nextSeq(companyId(), 'expense')),
      categoryId: item.categoryId,
      amountMinor: item.amountMinor,
      date: await today(),
      paidBy: 'company_cash',
      description: marker,
      serviceId: null,
      status: ExpenseStatus.Submitted
    });
    created += 1;
  }
  return created;
}

export async function addMaintenance(input: { vehicleId: string; type: string; date: string; description: string; costMinor?: number }): Promise<unknown> {
  if (!(await FleetVehicle.findById(input.vehicleId))) throw AppError.notFound();
  const created = await VehicleMaintenance.create({ vehicleId: input.vehicleId, type: input.type, date: new Date(input.date), description: input.description, costMinor: input.costMinor ?? 0 });
  return { id: String(created._id) };
}

export async function dashboard(includeFinance = true): Promise<unknown> {
  const [services, drivers, openItems, trial, expenses] = await Promise.all([
    ServiceJob.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    DriverProfile.countDocuments({ dispatchable: true }),
    includeFinance ? DriverOpenItem.find({ status: 'open' }).limit(500) : Promise.resolve([]),
    includeFinance ? trialBalance() : Promise.resolve(null),
    Expense.countDocuments({ status: ExpenseStatus.Submitted })
  ]);
  return {
    servicesByStatus: Object.fromEntries(services.map(row => [row._id, row.count])),
    dispatchableDrivers: drivers,
    expensesAwaitingApproval: expenses,
    ...(includeFinance
      ? {
          driverBalances: {
            companyOwesMinor: openItems.filter(item => item.direction === 'company_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor, 0),
            driverOwesMinor: openItems.filter(item => item.direction === 'driver_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor, 0)
          },
          trialBalance: trial
        }
      : {})
  };
}

export async function rebuildSummary(date: string): Promise<unknown> {
  const completed = await ServiceJob.countDocuments({ civilDate: date, status: ServiceStatus.Completed });
  const revenue = await JournalLine.aggregate<{ total: number }>([{ $match: { accountCode: ACCOUNT.revenue, date, direction: 'credit' } }, { $group: { _id: null, total: { $sum: '$amountMinor' } } }]);
  const summary = { date, servicesCompleted: completed, revenueMinor: revenue[0]?.total ?? 0, receiptsMinor: 0, expensesMinor: 0 };
  await DailySummary.findOneAndUpdate({ date }, { $set: summary }, { upsert: true });
  return summary;
}

export async function updatePolicies(patch: Record<string, unknown>): Promise<unknown> {
  const { Company } = await import('../access/models');
  const { readPolicies } = await import('./policies');
  const company = await Company.findById(companyId());
  if (!company) throw AppError.notFound();
  const next = readPolicies({ ...readPolicies(company.policies), ...patch });
  company.policies = next as unknown as Record<string, unknown>;
  company.markModified('policies');
  await company.save();
  return next;
}

export async function accruePayroll(who: string, input: { employeeId: string; period: string; amountMinor: number }): Promise<unknown> {
  if (!(await Employee.findById(input.employeeId))) throw AppError.notFound();
  const journal = await postJournalDirect(who, input);
  return journal;
}

async function postJournalDirect(who: string, input: { employeeId: string; period: string; amountMinor: number }) {
  const { withTransaction: txn } = await import('../../core/db/transaction');
  return txn(session =>
    postJournal(session, {
      postingKey: `payroll:${input.employeeId}:${input.period}`,
      date: `${input.period}-01`,
      module: 'payroll',
      sourceType: 'payroll',
      sourceId: `${input.employeeId}:${input.period}`,
      description: `Payroll accrual ${input.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.salaries, direction: 'debit', amountMinor: input.amountMinor, partyType: 'employee', partyId: input.employeeId },
        { accountCode: ACCOUNT.salariesPayable, direction: 'credit', amountMinor: input.amountMinor, partyType: 'employee', partyId: input.employeeId }
      ]
    })
  );
}
