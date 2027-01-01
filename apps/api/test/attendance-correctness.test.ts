import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Types } from 'mongoose';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { runWithTenant } from '../src/core/db/tenant-context';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { punctualityFor, shiftWindow, zonedInstant } from '../src/modules/ops/attendance-rules';
import { AttendanceSession } from '../src/modules/ops/models';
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

describe('attendance correctness', () => {
  it('classifies a 17:00 Asia/Dubai night shift from company time', () => {
    const start = zonedInstant('2026-12-28', 17 * 60, ZONE);
    expect(start.toISOString()).toBe('2026-12-28T13:00:00.000Z');
    expect(punctualityFor(zonedInstant('2026-12-28', 16 * 60 + 50, ZONE), start, 10)).toMatchObject({ punctuality: 'early', earlyMinutes: 10, lateMinutes: 0 });
    expect(punctualityFor(zonedInstant('2026-12-28', 17 * 60, ZONE), start, 10)).toMatchObject({ punctuality: 'on_time', lateMinutes: 0 });
    expect(punctualityFor(zonedInstant('2026-12-28', 17 * 60 + 5, ZONE), start, 10)).toMatchObject({ punctuality: 'on_time', lateMinutes: 0 });
    expect(punctualityFor(zonedInstant('2026-12-28', 17 * 60 + 11, ZONE), start, 10)).toMatchObject({ punctuality: 'late', lateMinutes: 11 });
    expect(punctualityFor(zonedInstant('2026-12-28', 18 * 60, ZONE), start, 10)).toMatchObject({ punctuality: 'late', lateMinutes: 60 });
    const window = shiftWindow('2026-12-28', { name: 'Night', startMinutes: 17 * 60, endMinutes: 1 * 60, graceMinutes: 10 }, ZONE, 60);
    expect(window.end.toISOString()).toBe(zonedInstant('2026-12-29', 1 * 60, ZONE).toISOString());
  });

  it('does not count a leftover open session as today Present', async () => {
    const { owner, companyId } = await ownerOf('att-fix-leftover');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Leftover', email: 'left@att-fix-leftover.test', password: PASSWORD, phone: '+971500006001' });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-28',
      effectiveTo: '2026-12-28'
    }), 201);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await AttendanceSession.collection.insertOne({
        companyId: new Types.ObjectId(companyId),
        employeeId: new Types.ObjectId(driver.body.data.employeeId),
        date: '2026-12-18',
        open: true,
        checkInAt: new Date('2026-12-18T05:00:00.000Z'),
        lateMinutes: 0,
        result: 'open',
        lifecycle: 'open',
        hoursStatus: 'unconfirmed'
      });
    });
    setAttendanceClock(() => zonedInstant('2026-12-28', 10 * 60, ZONE));
    const summary = await owner.get('/api/v1/attendance/summary?date=2026-12-28');
    expectStatus(summary, 200);
    expect(summary.body.data.timeZone).toBe(ZONE);
    const row = summary.body.data.rows.find((item: { employeeId: string }) => item.employeeId === driver.body.data.employeeId);
    expect(row.dayStatus).not.toBe('present');
    expect(row.openFromPreviousDay).toBe(true);
    expect(summary.body.data.counts.present).toBe(0);
    expectStatus(await (await login('left@att-fix-leftover.test')).get('/api/v1/attendance/summary'), 403);
  });

  it('closes a leftover session that has no scheduledEndAt', async () => {
    const { owner, companyId } = await ownerOf('att-fix-close');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'CloseLegacy', email: 'legacy@att-fix-close.test', password: PASSWORD, phone: '+971500006101' });
    expectStatus(driver, 201);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await AttendanceSession.collection.insertOne({
        companyId: new Types.ObjectId(companyId),
        employeeId: new Types.ObjectId(driver.body.data.employeeId),
        date: '2026-12-18',
        open: true,
        checkInAt: new Date('2026-12-18T05:00:00.000Z'),
        lateMinutes: 0,
        result: 'open',
        lifecycle: 'open',
        hoursStatus: 'unconfirmed'
      });
    });
    setAttendanceClock(() => zonedInstant('2026-12-19', 31, ZONE));
    const first = await owner.post('/api/v1/attendance/closeout').send({});
    expectStatus(first, 200);
    expect(first.body.data.flagged).toBe(1);
    expect(first.body.data.notified).toBe(1);
    const flagged = await owner.get('/api/v1/attendance');
    expect(flagged.body.data[0].lifecycle).toBe('missing_checkout');
    expect(flagged.body.data[0].open).toBe(true);
    const detail = await owner.get(`/api/v1/attendance/${flagged.body.data[0].id}`);
    expect(detail.body.data.scheduledEndAt).toBeTruthy();
    expect(detail.body.data.timeZone).toBe(ZONE);

    setAttendanceClock(() => zonedInstant('2026-12-19', 4 * 60 + 1, ZONE));
    const closed = await owner.post('/api/v1/attendance/closeout').send({});
    expectStatus(closed, 200);
    expect(closed.body.data.closed).toBe(1);
    const after = await owner.get('/api/v1/attendance');
    expect(after.body.data[0].lifecycle).toBe('auto_closed');
    expect(after.body.data[0].checkOutAt).toBeFalsy();
    expect(after.body.data[0].hoursStatus).toBe('unconfirmed');
  });

  it('sums confirmed hours from every session on the same day', async () => {
    const { owner } = await ownerOf('att-fix-hours');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Hours', email: 'hours@att-fix-hours.test', password: PASSWORD, phone: '+971500006201' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('hours@att-fix-hours.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60, ZONE).toISOString()), 201);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-07', 10 * 60, ZONE).toISOString(), 'hours-out-1'), 200);
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 11 * 60, ZONE).toISOString()), 201);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-07', 13 * 60, ZONE).toISOString(), 'hours-out-2'), 200);
    const report = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07');
    expectStatus(report, 200);
    expect(report.body.data.confirmedHoursMinutes).toBe(240);
    const row = report.body.data.rows.find((item: { employeeId: string }) => item.employeeId === driver.body.data.employeeId);
    expect(row.workedMinutes).toBe(240);
    expect(row.dayStatus).toBe('present');
  });

  it('computes confirmed minutes from check-in and check-out when workedMinutes is empty', async () => {
    const { owner, companyId } = await ownerOf('att-fix-fallback');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Fallback', email: 'fallback@att-fix-fallback.test', password: PASSWORD, phone: '+971500006301' });
    expectStatus(driver, 201);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await AttendanceSession.collection.insertOne({
        companyId: new Types.ObjectId(companyId),
        employeeId: new Types.ObjectId(driver.body.data.employeeId),
        date: '2026-12-07',
        open: false,
        checkInAt: new Date('2026-12-07T04:00:00.000Z'),
        checkOutAt: new Date('2026-12-07T06:30:00.000Z'),
        lateMinutes: 0,
        result: 'closed',
        lifecycle: 'closed',
        hoursStatus: 'confirmed',
        workedMinutes: null
      });
    });
    const report = await owner.get('/api/v1/attendance/reports?from=2026-12-07&to=2026-12-07');
    expectStatus(report, 200);
    expect(report.body.data.confirmedHoursMinutes).toBe(150);
  });

  it('rejects invalid dates and inverted ranges', async () => {
    const { owner } = await ownerOf('att-fix-dates');
    expectStatus(await owner.get('/api/v1/attendance/summary?date=not-a-date'), 400);
    expectStatus(await owner.get('/api/v1/attendance?date=2026-13-40'), 400);
    expectStatus(await owner.get('/api/v1/attendance/reports?from=2026-12-10&to=2026-12-01'), 400);
    expectStatus(await owner.get('/api/v1/attendance/reports?from=nope&to=2026-12-01'), 400);
  });

  it('keeps an overnight night-shift work date on the start date after midnight', async () => {
    const { owner } = await ownerOf('att-fix-night');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Night', email: 'night@att-fix-night.test', password: PASSWORD, phone: '+971500006401' });
    const night = await owner.post('/api/v1/shifts').send({ name: 'Night', startMinutes: 17 * 60, endMinutes: 1 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-28',
      effectiveTo: '2026-12-28'
    }), 201);
    const worker = await login('night@att-fix-night.test');
    const early = await checkInAt(worker, zonedInstant('2026-12-28', 16 * 60 + 50, ZONE).toISOString());
    expectStatus(early, 201);
    expect(early.body.data.punctuality).toBe('early');
    expect(early.body.data.date).toBe('2026-12-28');
    expect(early.body.data.shiftSnapshot.scheduledStartAt).toBe(zonedInstant('2026-12-28', 17 * 60, ZONE).toISOString());
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-28', 18 * 60, ZONE).toISOString(), 'night-out-early'), 200);

    const afterMidnight = await checkInAt(worker, zonedInstant('2026-12-29', 0, ZONE).toISOString());
    expectStatus(afterMidnight, 201);
    expect(afterMidnight.body.data.date).toBe('2026-12-28');
    setAttendanceClock(() => zonedInstant('2026-12-29', 0, ZONE));
    const startDay = await owner.get('/api/v1/attendance/summary?date=2026-12-28');
    expect(startDay.body.data.rows.find((row: { employeeId: string }) => row.employeeId === driver.body.data.employeeId).dayStatus).toBe('present');
    const nextDay = await owner.get('/api/v1/attendance/summary?date=2026-12-29');
    const nextRow = nextDay.body.data.rows.find((row: { employeeId: string }) => row.employeeId === driver.body.data.employeeId);
    expect(nextRow.dayStatus).toBe('present');
    expect(nextRow.openFromPreviousDay).toBe(true);
  });

  it('creates a new session, snapshot, and work date after the previous session is closed', async () => {
    const { owner } = await ownerOf('att-fix-next');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Next', email: 'next@att-fix-next.test', password: PASSWORD, phone: '+971500006501' });
    const night = await owner.post('/api/v1/shifts').send({ name: 'Night', startMinutes: 17 * 60, endMinutes: 1 * 60, graceMinutes: 10 });
    const morning = await owner.post('/api/v1/shifts').send({ name: 'Morning', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-28',
      effectiveTo: '2026-12-28'
    }), 201);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: morning.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [2],
      effectiveFrom: '2026-12-29',
      effectiveTo: '2026-12-29'
    }), 201);
    const worker = await login('next@att-fix-next.test');
    const first = await checkInAt(worker, zonedInstant('2026-12-28', 16 * 60 + 50, ZONE).toISOString());
    expectStatus(first, 201);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-28', 20 * 60, ZONE).toISOString(), 'next-out'), 200);
    const second = await checkInAt(worker, zonedInstant('2026-12-29', 8 * 60, ZONE).toISOString());
    expectStatus(second, 201);
    expect(second.body.data.id).not.toBe(first.body.data.id);
    expect(second.body.data.date).toBe('2026-12-29');
    expect(second.body.data.shiftSnapshot.name).toBe('Morning');
  });

  it('recomputes extra minutes when a correction is approved', async () => {
    const { owner } = await ownerOf('att-fix-corr');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Corr', email: 'corr@att-fix-corr.test', password: PASSWORD, phone: '+971500006601' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('corr@att-fix-corr.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, ZONE).toISOString()), 201);
    const sessionId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;
    expectStatus(await owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({ reason: 'Missed checkout' }), 200);
    setAttendanceClock(() => zonedInstant('2026-12-07', 17 * 60, ZONE));
    const correction = await worker.post(`/api/v1/attendance/${sessionId}/corrections`).send({
      requestedCheckOutAt: zonedInstant('2026-12-07', 16 * 60 + 30, ZONE).toISOString(),
      reason: 'Left at 16:30'
    });
    expectStatus(correction, 201);
    expectStatus(await owner.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const confirmed = await owner.get(`/api/v1/attendance/${sessionId}`);
    expect(confirmed.body.data.hoursStatus).toBe('confirmed');
    expect(confirmed.body.data.extraMinutes).toBe(30);
    expect(confirmed.body.data.departure).toBe('late_stay');
  });
});
