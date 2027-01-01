import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { deriveDayStatus, punctualityFor, shiftWindow, zonedInstant } from '../src/modules/ops/attendance-rules';
import { uploadSelfie } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';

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
  expectStatus(await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  }), 201);
  return login(`owner@${slug}.test`);
}

async function checkInAt(worker: Awaited<ReturnType<typeof login>>, iso: string) {
  setAttendanceClock(() => new Date(iso));
  const selfieAttachmentId = await uploadSelfie(worker);
  return worker.post('/api/v1/driver/check-in').set('Idempotency-Key', `in-${iso}-${selfieAttachmentId}`).send({ selfieAttachmentId });
}

afterEach(() => setAttendanceClock(null));

describe('attendance rules', () => {
  it('scores grace from scheduled start and keeps unassigned off the absent count', () => {
    const start = zonedInstant('2026-12-07', 8 * 60, 'Asia/Dubai');
    expect(punctualityFor(zonedInstant('2026-12-07', 7 * 60 + 45, 'Asia/Dubai'), start, 10).punctuality).toBe('early');
    expect(punctualityFor(zonedInstant('2026-12-07', 8 * 60 + 5, 'Asia/Dubai'), start, 10)).toMatchObject({ punctuality: 'on_time', lateMinutes: 0 });
    expect(punctualityFor(zonedInstant('2026-12-07', 8 * 60 + 10, 'Asia/Dubai'), start, 10)).toMatchObject({ punctuality: 'on_time', lateMinutes: 0 });
    expect(punctualityFor(zonedInstant('2026-12-07', 8 * 60 + 17, 'Asia/Dubai'), start, 10)).toMatchObject({ punctuality: 'late', lateMinutes: 17 });
    const window = shiftWindow('2026-12-07', { name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 }, 'Asia/Dubai', 60);
    expect(window.opens.toISOString()).toBe(zonedInstant('2026-12-07', 7 * 60, 'Asia/Dubai').toISOString());
    expect(deriveDayStatus({ hasSession: false, approvedLeave: false, assigned: false, conflict: false, workingDay: false, now: window.end, start: window.start, end: window.end })).toBe('unassigned');
  });

  it('resolves a New York DST spring-forward instant', () => {
    const instant = zonedInstant('2026-03-08', 3 * 60, 'America/New_York');
    expect(instant.toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });
});

describe('attendance phase 3', () => {
  it('records early, on-time, late, exact end, post-shift reject, and unscheduled reject', async () => {
    const owner = await ownerOf('att-p3-score');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Score', email: 'score@att-p3-score.test', password: PASSWORD, phone: '+971500002001' });
    const bare = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Bare', email: 'bare@att-p3-score.test', password: PASSWORD, phone: '+971500002002' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('score@att-p3-score.test');
    const early = await checkInAt(worker, zonedInstant('2026-12-07', 7 * 60 + 45, 'Asia/Dubai').toISOString());
    expectStatus(early, 201);
    expect(early.body.data.punctuality).toBe('early');
    expect(early.body.data.date).toBe('2026-12-07');
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'out-early').send({}), 200);

    const onTime = await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60 + 10, 'Asia/Dubai').toISOString());
    expectStatus(onTime, 201);
    expect(onTime.body.data.lateMinutes).toBe(0);
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'out-ontime').send({}), 200);

    const late = await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60 + 17, 'Asia/Dubai').toISOString());
    expectStatus(late, 201);
    expect(late.body.data.lateMinutes).toBe(17);
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'out-late').send({}), 200);

    const atEnd = await checkInAt(worker, zonedInstant('2026-12-07', 16 * 60, 'Asia/Dubai').toISOString());
    expectStatus(atEnd, 201);
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'out-end').send({}), 200);

    const after = await checkInAt(worker, zonedInstant('2026-12-07', 16 * 60 + 1, 'Asia/Dubai').toISOString());
    expectStatus(after, 422);

    const unscheduled = await checkInAt(await login('bare@att-p3-score.test'), zonedInstant('2026-12-07', 9 * 60, 'Asia/Dubai').toISOString());
    expectStatus(unscheduled, 422);

    const summary = await owner.get('/api/v1/attendance/summary?date=2026-12-07');
    expectStatus(summary, 200);
    expect(summary.body.data.rows.find((row: { employeeId: string }) => row.employeeId === bare.body.data.employeeId).dayStatus).toBe('unassigned');
    expect(summary.body.data.counts.absent).toBe(0);
  });

  it('uses the previous overnight work date and rejects an ambiguous dual window', async () => {
    const owner = await ownerOf('att-p3-night');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Night', email: 'night@att-p3-night.test', password: PASSWORD, phone: '+971500002101' });
    const night = await owner.post('/api/v1/shifts').send({ name: 'Night', startMinutes: 22 * 60, endMinutes: 6 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('night@att-p3-night.test');
    const overnight = await checkInAt(worker, zonedInstant('2026-12-08', 1 * 60, 'Asia/Dubai').toISOString());
    expectStatus(overnight, 201);
    expect(overnight.body.data.date).toBe('2026-12-07');
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'night-out').send({}), 200);

    const dual = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Dual', email: 'dual@att-p3-night.test', password: PASSWORD, phone: '+971500002102' });
    const morning = await owner.post('/api/v1/shifts').send({ name: 'Morning', startMinutes: 5 * 60, endMinutes: 13 * 60, graceMinutes: 0 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [dual.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const overlapAssign = await owner.post('/api/v1/shift-assignments').send({
      shiftId: morning.body.data.id,
      employeeIds: [dual.body.data.employeeId],
      workingDays: [2],
      effectiveFrom: '2026-12-08',
      effectiveTo: '2026-12-08'
    });
    expectStatus(overlapAssign, 422);
  });

  it('keeps tenant isolation on attendance reads', async () => {
    const ownerA = await ownerOf('att-p3-ten-a');
    const ownerB = await ownerOf('att-p3-ten-b');
    const driver = await ownerA.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Iso', email: 'iso@att-p3-ten-a.test', password: PASSWORD, phone: '+971500002201' });
    const shift = await ownerA.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 0, endMinutes: 1439, graceMinutes: 0 });
    expectStatus(await ownerA.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: '2020-01-01'
    }), 201);
    const worker = await login('iso@att-p3-ten-a.test');
    const checked = await checkInAt(worker, new Date().toISOString());
    expectStatus(checked, 201);
    expectStatus(await ownerB.get(`/api/v1/attendance/${checked.body.data.id}`), 404);
    expectStatus(await ownerB.get('/api/v1/shift-assignments'), 200);
    expect((await ownerB.get('/api/v1/shift-assignments')).body.data).toHaveLength(0);
  });
});
