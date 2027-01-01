import { civilDateInZone } from './timezone';
import { addDays, weekdayOf, type ShiftTimes } from './shifts';
import { minutesInTimeZone } from '@vsp/shared';

export function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function zonedMinutes(date: Date, timeZone: string): number {
  return minutesInTimeZone(date, timeZone);
}

/** Convert a company civil date and minutes-from-midnight into a UTC instant. */
export function zonedInstant(date: string, minutes: number, timeZone: string): Date {
  const hours = Math.floor(((minutes % 1440) + 1440) % 1440 / 60);
  const mins = ((minutes % 1440) + 1440) % 1440 % 60;
  const dayOffset = minutes >= 1440 ? 1 : minutes < 0 ? -1 : 0;
  const civil = dayOffset === 0 ? date : addDays(date, dayOffset);
  const target = `${civil}T${pad(hours)}:${pad(mins)}:00`;
  let utc = Date.parse(`${target}Z`);
  for (let i = 0; i < 4; i++) {
    const shownDate = civilDateInZone(new Date(utc), timeZone);
    const shownMinutes = minutesInTimeZone(new Date(utc), timeZone);
    const wanted = Date.parse(`${civil}T${pad(hours)}:${pad(mins)}:00Z`);
    const shown = Date.parse(`${shownDate}T${pad(Math.floor(shownMinutes / 60))}:${pad(shownMinutes % 60)}:00Z`);
    utc += wanted - shown;
  }
  return new Date(utc);
}

export function overnight(times: Pick<ShiftTimes, 'startMinutes' | 'endMinutes'>): boolean {
  return times.endMinutes <= times.startMinutes;
}

export function shiftWindow(date: string, times: ShiftTimes, timeZone: string, opensBefore: number) {
  const start = zonedInstant(date, times.startMinutes, timeZone);
  const end = overnight(times) ? zonedInstant(addDays(date, 1), times.endMinutes, timeZone) : zonedInstant(date, times.endMinutes, timeZone);
  const opens = new Date(start.getTime() - opensBefore * 60_000);
  return { start, end, opens };
}

export function punctualityFor(arrived: Date, start: Date, graceMinutes: number): { punctuality: 'early' | 'on_time' | 'late'; lateMinutes: number; earlyMinutes: number } {
  const delta = Math.round((arrived.getTime() - start.getTime()) / 60_000);
  if (delta < 0) return { punctuality: 'early', lateMinutes: 0, earlyMinutes: Math.abs(delta) };
  if (delta <= graceMinutes) return { punctuality: 'on_time', lateMinutes: 0, earlyMinutes: 0 };
  return { punctuality: 'late', lateMinutes: delta, earlyMinutes: 0 };
}

export function departureFor(left: Date, end: Date): { departure: 'early' | 'on_time' | 'late_stay'; earlyLeaveMinutes: number; extraMinutes: number } {
  const delta = Math.round((left.getTime() - end.getTime()) / 60_000);
  if (delta < 0) return { departure: 'early', earlyLeaveMinutes: Math.abs(delta), extraMinutes: 0 };
  if (delta === 0) return { departure: 'on_time', earlyLeaveMinutes: 0, extraMinutes: 0 };
  return { departure: 'late_stay', earlyLeaveMinutes: 0, extraMinutes: delta };
}

export function isWorkingDay(date: string, workingDays: number[]): boolean {
  return workingDays.includes(weekdayOf(date));
}

export type DayStatus = 'unassigned' | 'day_off' | 'approved_leave' | 'not_started' | 'not_checked_in' | 'present' | 'absent';

export function deriveDayStatus(input: {
  hasSession: boolean;
  approvedLeave: boolean;
  assigned: boolean;
  conflict: boolean;
  workingDay: boolean;
  now: Date;
  start: Date | null;
  end: Date | null;
}): DayStatus {
  if (input.hasSession) return 'present';
  if (input.approvedLeave) return 'approved_leave';
  if (!input.assigned || input.conflict) return 'unassigned';
  if (!input.workingDay) return 'day_off';
  if (input.start && input.now < input.start) return 'not_started';
  if (input.end && input.now <= input.end) return 'not_checked_in';
  return 'absent';
}
