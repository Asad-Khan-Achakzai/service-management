import { AppError } from '../../core/errors';
import { addDays } from './shifts';
import { overnight, shiftWindow, zonedInstant } from './attendance-rules';
import { civilDateInZone } from './timezone';

const CIVIL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface SessionLike {
  _id?: unknown;
  employeeId: unknown;
  date: string;
  open?: boolean;
  checkInAt: Date;
  checkOutAt?: Date | null;
  lateMinutes?: number;
  punctuality?: string;
  lifecycle?: string;
  hoursStatus?: string;
  workedMinutes?: number | null;
  extraMinutes?: number;
  earlyMinutes?: number;
  scheduledEndAt?: Date | null;
  selfieAttachmentId?: unknown;
  shiftId?: unknown;
  shiftSnapshot?: {
    name?: string;
    startMinutes: number;
    endMinutes: number;
    graceMinutes: number;
    scheduledStartAt?: Date;
    scheduledEndAt?: Date;
  } | null;
}

function isCivilDate(value: string): boolean {
  if (!CIVIL_DATE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

export function assertCivilDate(value: string | undefined, label = 'date'): asserts value is string {
  if (!value || !isCivilDate(value)) throw new AppError('VALIDATION', `${label} must be a company date`);
}

export function assertDateRange(from: string | undefined, to: string | undefined): asserts from is string {
  if (!from || !to) throw new AppError('VALIDATION', 'from and to dates are required');
  assertCivilDate(from, 'from');
  assertCivilDate(to, 'to');
  if (from > to) throw new AppError('VALIDATION', 'from cannot be after to');
}

export function assertDateRangeValues(from: string | undefined, to: string | undefined): { from: string; to: string } {
  assertDateRange(from, to);
  return { from, to: to as string };
}

export function sessionEndAt(row: SessionLike, timeZone: string): Date | null {
  if (row.scheduledEndAt) return new Date(row.scheduledEndAt);
  if (row.shiftSnapshot?.scheduledEndAt) return new Date(row.shiftSnapshot.scheduledEndAt);
  if (row.shiftSnapshot && row.date) {
    return shiftWindow(row.date, {
      name: row.shiftSnapshot.name ?? 'Shift',
      startMinutes: row.shiftSnapshot.startMinutes,
      endMinutes: row.shiftSnapshot.endMinutes,
      graceMinutes: row.shiftSnapshot.graceMinutes
    }, timeZone, 0).end;
  }
  if (row.date && CIVIL_DATE.test(row.date)) return zonedInstant(addDays(row.date, 1), 0, timeZone);
  return null;
}

export function hoursStatusOf(row: SessionLike): string {
  return row.hoursStatus ?? (row.checkOutAt ? 'confirmed' : 'unconfirmed');
}

export function confirmedWorkedMinutes(row: SessionLike): number {
  if (hoursStatusOf(row) !== 'confirmed') return 0;
  if (row.workedMinutes != null) return row.workedMinutes;
  if (row.checkInAt && row.checkOutAt) {
    return Math.max(0, Math.round((new Date(row.checkOutAt).getTime() - new Date(row.checkInAt).getTime()) / 60_000));
  }
  return 0;
}

export function isOvernightContinuation(row: SessionLike, workDate: string, now: Date, timeZone: string): boolean {
  if (!row.open) return false;
  if (row.date !== addDays(workDate, -1)) return false;
  const overnightShift = Boolean(row.shiftSnapshot && overnight(row.shiftSnapshot));
  const scheduledEnd = row.scheduledEndAt ?? row.shiftSnapshot?.scheduledEndAt ?? null;
  const endsNextDay = scheduledEnd ? civilDateInZone(new Date(scheduledEnd), timeZone) > row.date : false;
  if (!overnightShift && !endsNextDay) return false;
  const end = sessionEndAt(row, timeZone);
  return Boolean(end && now <= end);
}

export function sessionsForEmployeeDate<T extends SessionLike>(sessions: T[], employeeId: string, workDate: string): T[] {
  return sessions.filter(row => String(row.employeeId) === employeeId && row.date === workDate);
}

export function pickPrimarySession<T extends SessionLike>(rows: T[]): T | undefined {
  if (!rows.length) return undefined;
  const open = rows.find(row => row.open);
  if (open) return open;
  return [...rows].sort((a, b) => new Date(b.checkInAt).getTime() - new Date(a.checkInAt).getTime())[0];
}

export function daySessionSet<T extends SessionLike>(input: {
  sessions: T[];
  openSessions: T[];
  employeeId: string;
  workDate: string;
  today: string;
  now: Date;
  timeZone: string;
}): { daySessions: T[]; primary?: T; continuation?: T; leftoverOpen?: T } {
  const daySessions = sessionsForEmployeeDate(input.sessions, input.employeeId, input.workDate);
  const open = input.openSessions.find(row => String(row.employeeId) === input.employeeId);
  const continuation = input.workDate === input.today && open && isOvernightContinuation(open, input.workDate, input.now, input.timeZone)
    ? open
    : undefined;
  const leftoverOpen = open && open.date < input.workDate && !continuation ? open : undefined;
  const primary = pickPrimarySession(daySessions) ?? continuation;
  return { daySessions, primary, continuation, leftoverOpen };
}
