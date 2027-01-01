import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Types } from 'mongoose';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { runWithTenant } from '../src/core/db/tenant-context';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { zonedInstant } from '../src/modules/ops/attendance-rules';
import { Employee } from '../src/modules/ops/models';
import { uploadSelfie } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';
const ZONE = 'Asia/Dubai';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  expectStatus(await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD }), 200);
  return agent;
}

async function ownerOf(slug: string) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  return { owner: await login(`owner@${slug}.test`), companyId: created.body.data.id as string };
}

async function checkInAt(worker: Awaited<ReturnType<typeof login>>, iso: string) {
  setAttendanceClock(() => new Date(iso));
  const selfieAttachmentId = await uploadSelfie(worker);
  return worker.post('/api/v1/driver/check-in').set('Idempotency-Key', `in-${iso}-${selfieAttachmentId}`).send({ selfieAttachmentId });
}

async function checkOutAt(worker: Awaited<ReturnType<typeof login>>, iso: string, key: string) {
  setAttendanceClock(() => new Date(iso));
  return worker.post('/api/v1/driver/check-out').set('Idempotency-Key', key).send({});
}

afterEach(() => setAttendanceClock(null));

describe('attendance reports', () => {
  it('reconciles scheduled totals, confirmed hours, and employee or shift filters', async () => {
    const { owner } = await ownerOf('att-report');
    const present = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Present', email: 'present@att-report.test', password: PASSWORD, phone: '+971500010001' });
    const absent = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Absent', email: 'absent@att-report.test', password: PASSWORD, phone: '+971500010002' });
    const otherShift = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Owl', email: 'night@att-report.test', password: PASSWORD, phone: '+971500010003' });
    const day = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    const night = await owner.post('/api/v1/shifts').send({ name: 'Night', startMinutes: 17 * 60, endMinutes: 1 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: day.body.data.id,
      employeeIds: [present.body.data.employeeId, absent.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [otherShift.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('present@att-report.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60, ZONE).toISOString()), 201);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-07', 12 * 60, ZONE).toISOString(), 'report-out'), 200);
    setAttendanceClock(null);

    const report = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07');
    expectStatus(report, 200);
    const rows = report.body.data.rows as Array<{ employeeId: string; dayStatus: string; hoursStatus: string | null; workedMinutes: number | null }>;
    const scheduledRows = rows.filter(row => !['unassigned', 'day_off', 'approved_leave'].includes(row.dayStatus));
    const presentDays = scheduledRows.filter(row => row.dayStatus === 'present').length;
    const absentDays = scheduledRows.filter(row => row.dayStatus === 'absent').length;
    const openDays = scheduledRows.filter(row => row.dayStatus === 'not_started' || row.dayStatus === 'not_checked_in').length;
    expect(presentDays + absentDays + openDays).toBe(report.body.data.scheduled);
    expect(report.body.data.scheduled).toBe(3);
    expect(report.body.data.present).toBe(1);
    expect(report.body.data.absent).toBe(2);
    expect(report.body.data.confirmedHoursMinutes).toBe(240);
    const presentRow = rows.find(row => row.employeeId === present.body.data.employeeId);
    expect(presentRow?.hoursStatus).toBe('confirmed');
    expect(presentRow?.workedMinutes).toBe(240);
    const rollup = report.body.data.employees.find((row: { employeeId: string }) => row.employeeId === present.body.data.employeeId);
    expect(rollup.presentDays).toBe(1);
    expect(rollup.confirmedHoursMinutes).toBe(240);
    expect(report.body.data.employees.reduce((sum: number, row: { confirmedHoursMinutes: number }) => sum + row.confirmedHoursMinutes, 0)).toBe(report.body.data.confirmedHoursMinutes);

    const employeeReport = await owner.get(`/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07&employeeId=${present.body.data.employeeId}`);
    expect(employeeReport.body.data.rows).toHaveLength(1);
    expect(employeeReport.body.data.confirmedHoursMinutes).toBe(240);
    const employeeCsv = await owner.get(`/api/v1/attendance/reports.csv?from=2026-12-07&to=2026-12-07&employeeId=${present.body.data.employeeId}`);
    expect(employeeCsv.text).toContain('Present');
    expect(employeeCsv.text).toContain('Present');
    expect(employeeCsv.text).not.toContain('Absent');

    const shiftReport = await owner.get(`/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07&shiftId=${day.body.data.id}`);
    expect(shiftReport.body.data.rows.every((row: { employeeId: string }) => row.employeeId !== otherShift.body.data.employeeId)).toBe(true);
    expect(shiftReport.body.data.scheduled).toBe(2);
    const shiftCsv = await owner.get(`/api/v1/attendance/reports.csv?from=2026-12-07&to=2026-12-07&shiftId=${day.body.data.id}`);
    expect(shiftCsv.text).toContain('Day');
    expect(shiftCsv.text).not.toContain('Night');

    expectStatus(await owner.get('/api/v1/attendance/reports?from=2026-01-01&to=2026-12-07'), 400);
    expectStatus(await worker.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07'), 403);
  });

  it('keeps unconfirmed hours out of confirmed totals and includes inactive employees with sessions', async () => {
    const { owner, companyId } = await ownerOf('att-report-open');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Open', email: 'open@att-report-open.test', password: PASSWORD, phone: '+971500010101', joiningDate: '2026-12-01' });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('open@att-report-open.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60, ZONE).toISOString()), 201);
    setAttendanceClock(null);
    const openReport = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07');
    expect(openReport.body.data.confirmedHoursMinutes).toBe(0);
    expect(openReport.body.data.unconfirmedHours).toBeGreaterThan(0);
    expect(openReport.body.data.rows[0].hoursStatus).not.toBe('confirmed');
    const csv = await owner.get('/api/v1/attendance/reports.csv?from=2026-12-07&to=2026-12-07');
    expect(csv.text).toContain('Unconfirmed');

    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await Employee.updateOne({ _id: driver.body.data.employeeId }, { $set: { employmentStatus: 'inactive', leavingDate: new Date('2026-12-07T00:00:00.000Z') } });
    });
    const inactive = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-08');
    expect(inactive.body.data.rows.some((row: { employeeId: string; date: string }) => row.employeeId === driver.body.data.employeeId && row.date === '2026-12-07')).toBe(true);
    expect(inactive.body.data.rows.some((row: { employeeId: string; date: string }) => row.employeeId === driver.body.data.employeeId && row.date === '2026-12-08')).toBe(false);

    const beforeJoin = await owner.get('/api/v1/attendance/reports?from=2026-11-30&to=2026-11-30');
    expect(beforeJoin.body.data.rows.some((row: { employeeId: string }) => row.employeeId === driver.body.data.employeeId)).toBe(false);
  });

  it('does not count a suspended employee as absent on a later day with no session', async () => {
    const { owner, companyId } = await ownerOf('att-report-suspend');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Hold', email: 'hold@att-report-suspend.test', password: PASSWORD, phone: '+971500010201' });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-08'
    }), 201);
    const worker = await login('hold@att-report-suspend.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60, ZONE).toISOString()), 201);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-07', 12 * 60, ZONE).toISOString(), 'suspend-out'), 200);
    setAttendanceClock(null);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await Employee.updateOne({ _id: driver.body.data.employeeId }, { $set: { employmentStatus: 'suspended' } });
    });
    const nextDay = await owner.get('/api/v1/attendance/reports?from=2026-12-08&to=2026-12-08');
    expectStatus(nextDay, 200);
    expect(nextDay.body.data.rows.some((row: { employeeId: string }) => row.employeeId === driver.body.data.employeeId)).toBe(false);
    expect(nextDay.body.data.absent).toBe(0);
    const sessionDay = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07');
    expect(sessionDay.body.data.rows.some((row: { employeeId: string; dayStatus: string }) => row.employeeId === driver.body.data.employeeId && row.dayStatus === 'present')).toBe(true);
  });
});
