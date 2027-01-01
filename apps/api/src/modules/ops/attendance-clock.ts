let clock: () => Date = () => new Date();

export function attendanceNow(): Date {
  return clock();
}

export function setAttendanceClock(next: (() => Date) | null): void {
  clock = next ?? (() => new Date());
}
