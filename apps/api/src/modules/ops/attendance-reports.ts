import { AppError } from '../../core/errors';
import { AttendanceCorrection, Employee, AttendanceSession, LeaveRequest } from './models';
import { resolveAssignment } from './shifts';
import { deriveDayStatus, isWorkingDay, shiftWindow } from './attendance-rules';
import { companyPolicies } from './master';
import { civilDateInZone, companyTimezone } from './timezone';
import { attendanceNow } from './attendance-clock';
import { addDays } from './shifts';
import { assertDateRange, confirmedWorkedMinutes, daySessionSet, hoursStatusOf } from './attendance-day';

export interface ReportFilter {
  from: string;
  to: string;
  employeeId?: string;
  shiftId?: string;
}

const STATUS_LABEL: Record<string, string> = {
  present: 'Present',
  not_started: 'Not started',
  not_checked_in: 'Not checked in',
  absent: 'Absent',
  approved_leave: 'On leave',
  day_off: 'Day off',
  unassigned: 'Unassigned',
  early: 'Early',
  on_time: 'On time',
  late: 'Late',
  exceptional: 'Exceptional',
  unscheduled: 'Unscheduled',
  confirmed: 'Confirmed',
  unconfirmed: 'Unconfirmed',
  missing_checkout: 'Missing check-out',
  auto_closed: 'Auto-closed',
  force_closed: 'Force-closed',
  closed: 'Closed',
  open: 'Open'
};

function eachDate(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

function storedCivilDate(value?: Date | null): string | null {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}

function employedOn(employee: { joiningDate?: Date | null; leavingDate?: Date | null }, date: string): boolean {
  const joining = storedCivilDate(employee.joiningDate);
  const leaving = storedCivilDate(employee.leavingDate);
  if (joining && date < joining) return false;
  if (leaving && date > leaving) return false;
  return true;
}

function labelOf(value?: string | null): string {
  if (!value) return '';
  return STATUS_LABEL[value] ?? value;
}

export async function attendanceReport(filter: ReportFilter) {
  assertDateRange(filter.from, filter.to);
  if (addDays(filter.from, 93) < filter.to) throw new AppError('VALIDATION', 'Report range cannot exceed 93 days');
  const timeZone = await companyTimezone();
  const rules = await companyPolicies();
  const now = attendanceNow();
  const sessions = await AttendanceSession.find({ date: { $gte: addDays(filter.from, -1), $lte: filter.to }, ...(filter.employeeId ? { employeeId: filter.employeeId } : {}) });
  const today = civilDateInZone(now, timeZone);
  const openSessions = await AttendanceSession.find({ open: true, ...(filter.employeeId ? { employeeId: filter.employeeId } : {}) });
  const leaves = await LeaveRequest.find({ status: 'approved', from: { $lte: filter.to }, to: { $gte: filter.from }, ...(filter.employeeId ? { employeeId: filter.employeeId } : {}) });
  const historicalIds = [...new Set([
    ...sessions.map(row => String(row.employeeId)),
    ...openSessions.map(row => String(row.employeeId)),
    ...leaves.map(row => String(row.employeeId))
  ])];
  const employees = filter.employeeId
    ? await Employee.find({ _id: filter.employeeId })
    : await Employee.find({ $or: [{ employmentStatus: 'active' }, { _id: { $in: historicalIds } }] });
  const corrections = await AttendanceCorrection.find({}).sort({ createdAt: -1 }).limit(500);
  const rows: Array<{
    date: string;
    employeeId: string;
    employeeName: string;
    employeeCode: string;
    shiftId: string | null;
    shiftName: string | null;
    dayStatus: string;
    punctuality: string | null;
    lifecycle: string | null;
    lateMinutes: number;
    hoursStatus: string | null;
    workedMinutes: number | null;
    extraMinutes: number;
    checkInAt: Date | null;
    checkOutAt: Date | null;
    openFromPreviousDay: boolean;
  }> = [];
  let scheduled = 0;
  let present = 0;
  let late = 0;
  let absent = 0;
  let unassigned = 0;
  let missing = 0;
  let overtime = 0;
  let confirmedHours = 0;
  let unconfirmedHours = 0;
  for (const date of eachDate(filter.from, filter.to)) {
    for (const employee of employees) {
      if (!employedOn(employee, date)) continue;
      const resolved = await resolveAssignment(String(employee._id), date);
      if (filter.shiftId && String(resolved.shift?._id ?? '') !== filter.shiftId) continue;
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
      const leave = leaves.some(row => String(row.employeeId) === String(employee._id) && row.from <= date && row.to >= date);
      if (employee.employmentStatus !== 'active' && !session && !matched.daySessions.length && !matched.continuation && !leave) continue;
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
      if (dayStatus === 'unassigned') unassigned += 1;
      else if (dayStatus !== 'day_off' && dayStatus !== 'approved_leave') scheduled += 1;
      if (dayStatus === 'present') present += 1;
      if (dayStatus === 'absent') absent += 1;
      const lateDay = matched.daySessions.some(row => (row.lateMinutes ?? 0) > 0) || (session?.lateMinutes ?? 0) > 0;
      if (lateDay) late += 1;
      if (matched.daySessions.some(row => row.lifecycle === 'missing_checkout') || session?.lifecycle === 'missing_checkout' || matched.leftoverOpen?.lifecycle === 'missing_checkout') missing += 1;
      const confirmedSessions = matched.daySessions.filter(row => hoursStatusOf(row) === 'confirmed');
      const dayConfirmed = confirmedSessions.reduce((sum, row) => sum + confirmedWorkedMinutes(row), 0);
      const dayOvertime = confirmedSessions.reduce((sum, row) => sum + (row.extraMinutes ?? 0), 0);
      confirmedHours += dayConfirmed;
      overtime += dayOvertime;
      const hoursStatus = session ? hoursStatusOf(session) : matched.leftoverOpen ? hoursStatusOf(matched.leftoverOpen) : null;
      if (hoursStatus && hoursStatus !== 'confirmed') unconfirmedHours += 1;
      const workedMinutes = hoursStatus === 'confirmed' ? dayConfirmed || (session ? confirmedWorkedMinutes(session) : null) : null;
      rows.push({
        date,
        employeeId: String(employee._id),
        employeeName: employee.name,
        employeeCode: employee.code,
        shiftId: resolved.shift?._id ? String(resolved.shift._id) : session?.shiftId ? String(session.shiftId) : null,
        shiftName: session?.shiftSnapshot?.name ?? resolved.times?.name ?? null,
        dayStatus,
        punctuality: session?.punctuality ?? null,
        lifecycle: session?.lifecycle ?? matched.leftoverOpen?.lifecycle ?? null,
        lateMinutes: session?.lateMinutes ?? 0,
        hoursStatus,
        workedMinutes,
        extraMinutes: dayOvertime,
        checkInAt: session?.checkInAt ?? null,
        checkOutAt: session?.checkOutAt ?? null,
        openFromPreviousDay: Boolean(matched.leftoverOpen || matched.continuation)
      });
    }
  }
  const rangeSessions = sessions.filter(row => row.date >= filter.from && row.date <= filter.to);
  const rangeCorrections = corrections.filter(row => {
    const session = rangeSessions.find(item => String(item._id) === String(row.sessionId));
    return Boolean(session);
  });
  const employeesRollup = employees.map(employee => {
    const employeeRows = rows.filter(row => row.employeeId === String(employee._id));
    const scheduledDays = employeeRows.filter(row => row.dayStatus !== 'unassigned' && row.dayStatus !== 'day_off' && row.dayStatus !== 'approved_leave').length;
    return {
      employeeId: String(employee._id),
      employeeName: employee.name,
      employeeCode: employee.code,
      scheduledDays,
      presentDays: employeeRows.filter(row => row.dayStatus === 'present').length,
      lateDays: employeeRows.filter(row => (row.lateMinutes ?? 0) > 0).length,
      absentDays: employeeRows.filter(row => row.dayStatus === 'absent').length,
      leaveDays: employeeRows.filter(row => row.dayStatus === 'approved_leave').length,
      dayOffDays: employeeRows.filter(row => row.dayStatus === 'day_off').length,
      notStartedDays: employeeRows.filter(row => row.dayStatus === 'not_started').length,
      notCheckedInDays: employeeRows.filter(row => row.dayStatus === 'not_checked_in').length,
      confirmedHoursMinutes: employeeRows.reduce((sum, row) => sum + (row.hoursStatus === 'confirmed' ? row.workedMinutes ?? 0 : 0), 0),
      unconfirmedHours: employeeRows.filter(row => row.hoursStatus && row.hoursStatus !== 'confirmed').length,
      overtimeMinutes: employeeRows.reduce((sum, row) => sum + (row.extraMinutes ?? 0), 0),
      corrections: rangeCorrections.filter(row => String(row.employeeId) === String(employee._id)).length
    };
  }).filter(row => rows.some(item => item.employeeId === row.employeeId));
  return {
    from: filter.from,
    to: filter.to,
    timeZone,
    scheduled,
    present,
    late,
    absent,
    unassigned,
    missingCheckout: missing,
    confirmedHoursMinutes: confirmedHours,
    unconfirmedHours,
    overtimeMinutes: overtime,
    employees: employeesRollup,
    corrections: rangeCorrections.map(row => ({ id: String(row._id), sessionId: String(row.sessionId), status: row.status, reason: row.reason })),
    scheduledPresentPercent: scheduled ? Math.round((present / scheduled) * 1000) / 10 : 0,
    rows
  };
}

export function attendanceReportCsv(report: Awaited<ReturnType<typeof attendanceReport>>): string {
  const lines = ['date,employeeCode,employeeName,shiftName,dayStatus,punctuality,lifecycle,minutesAfterScheduledStart,hoursStatus,workedMinutes,extraMinutes,checkInAt,checkOutAt'];
  for (const row of report.rows) {
    lines.push([
      row.date,
      row.employeeCode,
      JSON.stringify(row.employeeName),
      JSON.stringify(row.shiftName ?? ''),
      labelOf(row.dayStatus),
      labelOf(row.punctuality),
      labelOf(row.lifecycle),
      String(row.lateMinutes),
      row.hoursStatus == null ? '' : labelOf(row.hoursStatus),
      row.hoursStatus == null ? '' : row.hoursStatus === 'confirmed' ? String(row.workedMinutes ?? '') : 'Unconfirmed',
      String(row.extraMinutes),
      row.checkInAt ? new Date(row.checkInAt).toISOString() : '',
      row.checkOutAt ? new Date(row.checkOutAt).toISOString() : ''
    ].join(','));
  }
  return lines.join('\n');
}
