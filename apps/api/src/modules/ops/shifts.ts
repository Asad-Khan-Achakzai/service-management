import { Types, type ClientSession } from 'mongoose';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { companyPolicies } from './master';
import { notifyEmployee } from '../notifications/business-events';
import { companyToday } from './timezone';
import {
  Employee,
  EmployeeShiftAssignment,
  Shift,
  ShiftRevision,
  type EmployeeShiftAssignmentDoc,
  type ShiftDoc
} from './models';

export interface ShiftTimes {
  name: string;
  startMinutes: number;
  endMinutes: number;
  graceMinutes: number;
}

function actorId(): string {
  return requireTenantContext().actor.id ?? requireTenantContext().actor.label;
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + days));
  return next.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
}

export function coversDate(row: { effectiveFrom: string; effectiveTo?: string | null; cancelled?: boolean }, date: string): boolean {
  if (row.cancelled) return false;
  if (row.effectiveFrom > date) return false;
  if (row.effectiveTo && row.effectiveTo < date) return false;
  return true;
}

function rangesOverlap(aFrom: string, aTo: string | null | undefined, bFrom: string, bTo: string | null | undefined): boolean {
  const aEnd = aTo ?? '9999-12-31';
  const bEnd = bTo ?? '9999-12-31';
  return aFrom <= bEnd && bFrom <= aEnd;
}

function assertMinutes(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 1439) throw new AppError('VALIDATION', `${label} must be between 00:00 and 23:59`);
}

function overnight(times: ShiftTimes): boolean {
  return times.endMinutes <= times.startMinutes;
}

function checkInOpens(times: ShiftTimes, opensBefore: number): number {
  return times.startMinutes - opensBefore;
}

async function timesOnDate(shift: ShiftDoc & { _id: Types.ObjectId }, date: string, session?: ClientSession): Promise<ShiftTimes> {
  const query = ShiftRevision.find({ shiftId: shift._id }).sort({ effectiveFrom: 1, changedAt: 1 });
  if (session) query.session(session);
  const revisions = await query;
  let current: ShiftTimes = revisions[0]
    ? revisions[0].previous
    : { name: shift.name, startMinutes: shift.startMinutes, endMinutes: shift.endMinutes, graceMinutes: shift.graceMinutes };
  for (const revision of revisions) {
    if (revision.effectiveFrom <= date) current = revision.next;
    else break;
  }
  return current;
}

function mapShift(row: ShiftDoc & { _id: Types.ObjectId }) {
  return {
    id: String(row._id),
    name: row.name,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    graceMinutes: row.graceMinutes,
    active: row.active,
    overnight: row.endMinutes <= row.startMinutes,
    deactivatedEffectiveDate: row.deactivatedEffectiveDate ?? null
  };
}

function mapAssignment(row: EmployeeShiftAssignmentDoc & { _id: Types.ObjectId }, extra: Record<string, unknown> = {}) {
  return {
    id: String(row._id),
    employeeId: String(row.employeeId),
    shiftId: String(row.shiftId),
    workingDays: row.workingDays,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    assignedBy: row.assignedBy,
    endedBy: row.endedBy ?? null,
    endReason: row.endReason ?? null,
    cancelled: row.cancelled,
    ...extra
  };
}

async function lockEmployees(employeeIds: string[], session: ClientSession): Promise<void> {
  const ordered = [...new Set(employeeIds)].sort();
  for (const id of ordered) {
    const updated = await Employee.findOneAndUpdate(
      { _id: id, employmentStatus: 'active' },
      { $inc: { shiftAssignmentVersion: 1 } },
      { new: true, session }
    );
    if (!updated) throw new AppError('VALIDATION', 'Each assigned employee must exist and be active');
  }
}

async function assignmentsFor(employeeId: string, session: ClientSession) {
  return EmployeeShiftAssignment.find({ employeeId, cancelled: false }).session(session);
}

async function assertNoOverlap(employeeId: string, from: string, to: string | null, ignoreId: string | null, session: ClientSession): Promise<void> {
  const rows = await assignmentsFor(employeeId, session);
  for (const row of rows) {
    if (ignoreId && String(row._id) === ignoreId) continue;
    if (rangesOverlap(from, to, row.effectiveFrom, row.effectiveTo)) {
      throw new AppError('BUSINESS_RULE', 'This employee already has a shift assignment covering those dates');
    }
  }
}

async function assertOvernightWindows(
  employeeId: string,
  shift: ShiftDoc & { _id: Types.ObjectId },
  workingDays: number[],
  from: string,
  to: string | null,
  ignoreId: string | null,
  session: ClientSession
): Promise<void> {
  const rules = await companyPolicies();
  const rows = await assignmentsFor(employeeId, session);
  const proposed = { shift, workingDays, effectiveFrom: from, effectiveTo: to };
  const neighbors = rows.filter(row => !ignoreId || String(row._id) !== ignoreId);
  const datesToCheck = new Set<string>([from, addDays(from, -1)]);
  if (to) {
    datesToCheck.add(to);
    datesToCheck.add(addDays(to, 1));
  }
  for (const row of neighbors) {
    datesToCheck.add(row.effectiveFrom);
    datesToCheck.add(addDays(row.effectiveFrom, -1));
    if (row.effectiveTo) {
      datesToCheck.add(row.effectiveTo);
      datesToCheck.add(addDays(row.effectiveTo, 1));
    }
  }
  for (const date of datesToCheck) {
    const current = await resolveProposedOrStored(employeeId, date, proposed, ignoreId, session);
    const next = await resolveProposedOrStored(employeeId, addDays(date, 1), proposed, ignoreId, session);
    if (!current || !next) continue;
    if (!current.workingDays.includes(weekdayOf(date)) || !next.workingDays.includes(weekdayOf(addDays(date, 1)))) continue;
    const currentTimes = await timesOnDate(current.shift, date, session);
    const nextTimes = await timesOnDate(next.shift, addDays(date, 1), session);
    if (!overnight(currentTimes)) continue;
    const nextOpen = checkInOpens(nextTimes, rules.checkInOpensMinutesBefore);
    const overnightEnd = currentTimes.endMinutes;
    if (nextOpen < overnightEnd || (nextOpen < 0 && nextOpen + 1440 < overnightEnd)) {
      throw new AppError('BUSINESS_RULE', 'Overnight shift windows cannot overlap across consecutive dates');
    }
  }
}

async function resolveProposedOrStored(
  employeeId: string,
  date: string,
  proposed: { shift: ShiftDoc & { _id: Types.ObjectId }; workingDays: number[]; effectiveFrom: string; effectiveTo: string | null },
  ignoreId: string | null,
  session: ClientSession
): Promise<{ shift: ShiftDoc & { _id: Types.ObjectId }; workingDays: number[] } | null> {
  if (coversDate(proposed, date)) return { shift: proposed.shift, workingDays: proposed.workingDays };
  const rows = await assignmentsFor(employeeId, session);
  const match = rows.find(row => (!ignoreId || String(row._id) !== ignoreId) && coversDate(row, date));
  if (!match) return null;
  const shift = await Shift.findById(match.shiftId).session(session);
  if (!shift) return null;
  return { shift, workingDays: match.workingDays };
}

export async function createShift(input: { name: string; startMinutes: number; endMinutes: number; graceMinutes?: number }): Promise<unknown> {
  const name = input.name.trim();
  if (!name) throw new AppError('VALIDATION', 'Shift name is required');
  assertMinutes(input.startMinutes, 'Start time');
  assertMinutes(input.endMinutes, 'End time');
  const graceMinutes = input.graceMinutes ?? 10;
  if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 180) throw new AppError('VALIDATION', 'Grace must be between 0 and 180 minutes');
  try {
    const created = await Shift.create({ name, startMinutes: input.startMinutes, endMinutes: input.endMinutes, graceMinutes, active: true });
    return mapShift(created);
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A shift with that name already exists');
    throw err;
  }
}

export async function listShifts(): Promise<unknown[]> {
  const rows = await Shift.find({}).sort({ name: 1 });
  return rows.map(mapShift);
}

export async function getShift(id: string): Promise<unknown> {
  const shift = await Shift.findById(id);
  if (!shift) throw AppError.notFound();
  const today = await companyToday();
  const assignments = await EmployeeShiftAssignment.find({ shiftId: shift._id }).sort({ effectiveFrom: -1 });
  const employees = await Employee.find({ _id: { $in: assignments.map(row => row.employeeId) } });
  const names = new Map(employees.map(row => [String(row._id), row.name]));
  return {
    ...mapShift(shift),
    assignments: assignments.map(row => mapAssignment(row, {
      employeeName: names.get(String(row.employeeId)) ?? null,
      current: coversDate(row, today)
    }))
  };
}

export async function updateShift(id: string, input: { name?: string; startMinutes?: number; endMinutes?: number; graceMinutes?: number; effectiveDate?: string }, actor: string): Promise<unknown> {
  return withTransaction(async session => {
    const shift = await Shift.findById(id).session(session);
    if (!shift) throw AppError.notFound();
    const nextName = input.name?.trim() || shift.name;
    const timesChanged = input.startMinutes != null || input.endMinutes != null || input.graceMinutes != null;
    if (timesChanged && !input.effectiveDate) throw new AppError('VALIDATION', 'An effective date is required to change shift times');
    if (input.startMinutes != null) assertMinutes(input.startMinutes, 'Start time');
    if (input.endMinutes != null) assertMinutes(input.endMinutes, 'End time');
    const previous = { name: shift.name, startMinutes: shift.startMinutes, endMinutes: shift.endMinutes, graceMinutes: shift.graceMinutes };
    const next = {
      name: nextName,
      startMinutes: input.startMinutes ?? shift.startMinutes,
      endMinutes: input.endMinutes ?? shift.endMinutes,
      graceMinutes: input.graceMinutes ?? shift.graceMinutes
    };
    if (timesChanged) {
      await ShiftRevision.create([{
        shiftId: shift._id,
        effectiveFrom: input.effectiveDate,
        previous,
        next,
        changedBy: actor,
        changedAt: new Date()
      }], { session });
    }
    shift.name = next.name;
    shift.startMinutes = next.startMinutes;
    shift.endMinutes = next.endMinutes;
    shift.graceMinutes = next.graceMinutes;
    await shift.save({ session });
    await writeAudit(session, { action: 'shift.update', entityType: 'shift', entityId: id, before: previous, after: { ...next, effectiveDate: input.effectiveDate ?? null } });
    return mapShift(shift);
  });
}

export async function deactivateShift(id: string, effectiveDate: string, actor: string): Promise<unknown> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) throw new AppError('VALIDATION', 'An effective company date is required');
  return withTransaction(async session => {
    const shift = await Shift.findById(id).session(session);
    if (!shift) throw AppError.notFound();
    const assignments = await EmployeeShiftAssignment.find({ shiftId: shift._id, cancelled: false }).session(session);
    const employeeIds = assignments.filter(row => !row.effectiveTo || row.effectiveTo >= effectiveDate).map(row => String(row.employeeId));
    await lockEmployees(employeeIds, session);
    const endOn = addDays(effectiveDate, -1);
    for (const row of assignments) {
      if (row.effectiveTo && row.effectiveTo < effectiveDate) continue;
      if (row.effectiveFrom >= effectiveDate) {
        row.cancelled = true;
        row.effectiveTo = addDays(row.effectiveFrom, -1);
      } else {
        row.effectiveTo = endOn;
      }
      row.endedBy = actor;
      row.endReason = 'shift_deactivated';
      await row.save({ session });
    }
    shift.active = false;
    shift.deactivatedEffectiveDate = effectiveDate;
    await shift.save({ session });
    await writeAudit(session, { action: 'shift.deactivate', entityType: 'shift', entityId: id, after: { effectiveDate } });
    return mapShift(shift);
  });
}

export async function listAssignments(filter: { shiftId?: string; employeeId?: string }): Promise<unknown[]> {
  const query: Record<string, unknown> = {};
  if (filter.shiftId) query.shiftId = filter.shiftId;
  if (filter.employeeId) query.employeeId = filter.employeeId;
  const rows = await EmployeeShiftAssignment.find(query).sort({ effectiveFrom: -1 });
  const employees = await Employee.find({ _id: { $in: rows.map(row => row.employeeId) } });
  const shifts = await Shift.find({ _id: { $in: rows.map(row => row.shiftId) } });
  const employeeNames = new Map(employees.map(row => [String(row._id), { name: row.name, code: row.code }]));
  const shiftNames = new Map(shifts.map(row => [String(row._id), row.name]));
  const today = await companyToday();
  return rows.map(row => mapAssignment(row, {
    employeeName: employeeNames.get(String(row.employeeId))?.name ?? null,
    employeeCode: employeeNames.get(String(row.employeeId))?.code ?? null,
    shiftName: shiftNames.get(String(row.shiftId)) ?? null,
    current: coversDate(row, today)
  }));
}

export async function assignEmployees(actor: string, input: {
  shiftId: string;
  employeeIds: string[];
  workingDays?: number[];
  effectiveFrom: string;
  effectiveTo?: string | null;
  endPrevious?: boolean;
}): Promise<unknown> {
  if (!input.employeeIds.length) throw new AppError('VALIDATION', 'Select at least one employee');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom)) throw new AppError('VALIDATION', 'effectiveFrom must be a company date');
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) throw new AppError('VALIDATION', 'effectiveTo cannot be before effectiveFrom');
  const rules = await companyPolicies();
  const workingDays = (input.workingDays?.length ? input.workingDays : rules.defaultWorkingDays)
    .map(value => Math.trunc(Number(value)))
    .filter(value => value >= 0 && value <= 6);
  if (!workingDays.length) throw new AppError('VALIDATION', 'Select at least one working day');

  return withTransaction(async session => {
    const shift = await Shift.findById(input.shiftId).session(session);
    if (!shift) throw AppError.notFound();
    if (!shift.active || (shift.deactivatedEffectiveDate && shift.deactivatedEffectiveDate <= input.effectiveFrom)) {
      throw new AppError('BUSINESS_RULE', 'A deactivated shift cannot receive new assignments from its effective date');
    }
    await lockEmployees(input.employeeIds, session);
    const created = [];
    for (const employeeId of [...input.employeeIds].sort()) {
      if (input.endPrevious) {
        const current = (await assignmentsFor(employeeId, session)).find(row => coversDate(row, input.effectiveFrom) || row.effectiveFrom >= input.effectiveFrom);
        if (current) {
          if (current.effectiveFrom >= input.effectiveFrom) {
            current.cancelled = true;
            current.effectiveTo = addDays(current.effectiveFrom, -1);
          } else {
            current.effectiveTo = addDays(input.effectiveFrom, -1);
          }
          current.endedBy = actor;
          current.endReason = 'reassigned';
          await current.save({ session });
        }
      }
      await assertNoOverlap(employeeId, input.effectiveFrom, input.effectiveTo ?? null, null, session);
      await assertOvernightWindows(employeeId, shift, workingDays, input.effectiveFrom, input.effectiveTo ?? null, null, session);
      const rows = await EmployeeShiftAssignment.create([{
        employeeId,
        shiftId: shift._id,
        workingDays,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        assignedBy: actor,
        cancelled: false
      }], { session });
      created.push(mapAssignment(rows[0]!));
      await notifyEmployee(session, employeeId, {
        type: 'shift.assigned',
        dedupKey: `shift:${String(rows[0]!._id)}:assigned`,
        actorId: actor,
        title: 'Shift assigned',
        body: `You were assigned to ${shift.name} from ${input.effectiveFrom}.`,
        destination: { kind: 'my_attendance' }
      });
    }
    await writeAudit(session, { action: 'shift.assign', entityType: 'shift', entityId: input.shiftId, after: { employeeIds: input.employeeIds, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null } });
    return { assignments: created };
  });
}

export async function endAssignment(id: string, effectiveTo: string, actor: string, reason?: string): Promise<unknown> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveTo)) throw new AppError('VALIDATION', 'effectiveTo must be a company date');
  return withTransaction(async session => {
    const row = await EmployeeShiftAssignment.findById(id).session(session);
    if (!row) throw AppError.notFound();
    await lockEmployees([String(row.employeeId)], session);
    if (effectiveTo < row.effectiveFrom) {
      row.cancelled = true;
      row.effectiveTo = addDays(row.effectiveFrom, -1);
    } else {
      row.effectiveTo = effectiveTo;
    }
    row.endedBy = actor;
    row.endReason = reason ?? 'ended';
    await row.save({ session });
    await writeAudit(session, { action: 'shift.assignment.end', entityType: 'employee_shift_assignment', entityId: id, after: { effectiveTo: row.effectiveTo, reason: row.endReason } });
    await notifyEmployee(session, row.employeeId, {
      type: 'shift.assigned',
      dedupKey: `shift:${id}:ended:${row.effectiveTo}`,
      actorId: actor,
      title: 'Shift assignment ended',
      body: `Your shift assignment ends on ${row.effectiveTo}.`,
      destination: { kind: 'my_attendance' }
    });
    return mapAssignment(row);
  });
}

export async function resolveAssignment(employeeId: string, date: string, session?: ClientSession) {
  const query = EmployeeShiftAssignment.find({ employeeId, cancelled: false });
  if (session) query.session(session);
  const rows = await query;
  const matches = rows.filter(row => coversDate(row, date));
  if (matches.length > 1) return { conflict: true as const, assignment: null, shift: null, times: null };
  const assignment = matches[0] ?? null;
  if (!assignment) return { conflict: false as const, assignment: null, shift: null, times: null };
  const shiftQuery = Shift.findById(assignment.shiftId);
  if (session) shiftQuery.session(session);
  const shift = await shiftQuery;
  if (!shift) return { conflict: false as const, assignment, shift: null, times: null };
  if (!shift.active && shift.deactivatedEffectiveDate && date >= shift.deactivatedEffectiveDate) {
    return { conflict: false as const, assignment, shift, times: null };
  }
  return { conflict: false as const, assignment, shift, times: await timesOnDate(shift, date, session) };
}

export { actorId };
