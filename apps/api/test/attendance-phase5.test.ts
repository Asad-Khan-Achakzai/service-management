import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { zonedInstant } from '../src/modules/ops/attendance-rules';
import { assignAlwaysOpenShift, checkInWithSelfie, uploadSelfie } from './helpers';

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

afterEach(() => setAttendanceClock(null));

describe('attendance phase 5', () => {
  it('flags missing check-out, notifies once, and auto-closes without inventing hours', async () => {
    const owner = await ownerOf('att-p5-close');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Close', email: 'close@att-p5-close.test', password: PASSWORD, phone: '+971500004001' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('close@att-p5-close.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 9 * 60, 'Asia/Dubai'));
    const selfieAttachmentId = await uploadSelfie(worker);
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'p5-in').send({ selfieAttachmentId }), 201);

    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 31, 'Asia/Dubai'));
    const first = await owner.post('/api/v1/attendance/closeout').send({});
    expectStatus(first, 200);
    expect(first.body.data.flagged).toBe(1);
    expect(first.body.data.notified).toBe(1);
    expect(first.body.data.closed).toBe(0);
    const open = await owner.get('/api/v1/attendance');
    expect(open.body.data[0].lifecycle).toBe('missing_checkout');
    expect(open.body.data[0].open).toBe(true);
    expect(open.body.data[0].hoursStatus).toBe('unconfirmed');

    const retry = await owner.post('/api/v1/attendance/closeout').send({});
    expect(retry.body.data.notified).toBe(0);

    setAttendanceClock(() => zonedInstant('2026-12-07', 20 * 60 + 1, 'Asia/Dubai'));
    const closed = await owner.post('/api/v1/attendance/closeout').send({});
    expect(closed.body.data.closed).toBe(1);
    const after = await owner.get('/api/v1/attendance');
    expect(after.body.data[0].lifecycle).toBe('auto_closed');
    expect(after.body.data[0].checkOutAt).toBeFalsy();
    expect(after.body.data[0].hoursStatus).toBe('unconfirmed');
    expect(after.body.data[0].workedMinutes).toBeFalsy();
  });

  it('force-closes without hours, confirms hours only after an approved correction, and rejects self-approval', async () => {
    const owner = await ownerOf('att-p5-force');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Force', email: 'force@att-p5-force.test', password: PASSWORD, phone: '+971500004101' });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('force@att-p5-force.test');
    expectStatus(await checkInWithSelfie(worker), 201);
    const sessionId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;
    expectStatus(await owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({}), 400);
    expectStatus(await owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({ reason: 'Device lost' }), 200);
    const forced = await owner.get(`/api/v1/attendance/${sessionId}`);
    expect(forced.body.data.lifecycle).toBe('force_closed');
    expect(forced.body.data.checkOutAt).toBeFalsy();
    expect(forced.body.data.hoursStatus).toBe('unconfirmed');

    const correction = await worker.post(`/api/v1/attendance/${sessionId}/corrections`).send({ requestedCheckOutAt: new Date().toISOString(), reason: 'Forgot to check out' });
    expectStatus(correction, 201);
    expectStatus(await worker.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    expectStatus(await owner.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const confirmed = await owner.get(`/api/v1/attendance/${sessionId}`);
    expect(confirmed.body.data.hoursStatus).toBe('confirmed');
    expect(confirmed.body.data.checkOutAt).toBeTruthy();
  });

  it('rejects leave check-in, keeps a present session after later leave approval, and blocks post-shift dispatch unless authorized', async () => {
    const owner = await ownerOf('att-p5-leave');
    await owner.post('/api/v1/catalogue/seed').send({});
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Leave', email: 'leave@att-p5-leave.test', password: PASSWORD, phone: '+971500004201' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('leave@att-p5-leave.test');
    const leave = await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-07', to: '2026-12-07', reason: 'Family' });
    expectStatus(leave, 201);
    expectStatus(await owner.patch(`/api/v1/leave/${leave.body.data.id}`).send({ status: 'approved' }), 200);
    setAttendanceClock(() => zonedInstant('2026-12-07', 9 * 60, 'Asia/Dubai'));
    const selfieAttachmentId = await uploadSelfie(worker);
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'leave-in').send({ selfieAttachmentId }), 422);

    const present = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Present', email: 'present@att-p5-leave.test', password: PASSWORD, phone: '+971500004202' });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [present.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const presentWorker = await login('present@att-p5-leave.test');
    const presentSelfie = await uploadSelfie(presentWorker);
    expectStatus(await presentWorker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'present-in').send({ selfieAttachmentId: presentSelfie }), 201);
    const laterLeave = await presentWorker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-07', to: '2026-12-07' });
    expectStatus(await owner.patch(`/api/v1/leave/${laterLeave.body.data.id}`).send({ status: 'approved' }), 200);
    const summary = await owner.get('/api/v1/attendance/summary?date=2026-12-07');
    expect(summary.body.data.rows.find((row: { employeeId: string }) => row.employeeId === present.body.data.employeeId).dayStatus).toBe('present');

    const dispatchDriver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Dispatch', email: 'dispatch@att-p5-leave.test', password: PASSWORD, phone: '+971500004203' });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [dispatchDriver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const dispatchWorker = await login('dispatch@att-p5-leave.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 9 * 60, 'Asia/Dubai'));
    const dispatchSelfie = await uploadSelfie(dispatchWorker);
    expectStatus(await dispatchWorker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'dispatch-in').send({ selfieAttachmentId: dispatchSelfie }), 201);

    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500004299' });
    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 54001' });
    const tyre = (await owner.post('/api/v1/catalogue/seed').send({})).body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    const service = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina', lat: 25.08, lng: 55.14 }
    });
    const submitted = await owner.post(`/api/v1/services/${service.body.data.id}/submit`).send({ version: 0 });
    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 5, 'Asia/Dubai'));
    const blocked = await owner.post(`/api/v1/services/${service.body.data.id}/assign`).set('Idempotency-Key', 'after-shift').send({ driverId: dispatchDriver.body.data.id, version: submitted.body.data.version });
    expectStatus(blocked, 422);

    expectStatus(await owner.post('/api/v1/operational-authorizations').send({
      employeeId: dispatchDriver.body.data.employeeId,
      reason: 'Finish nearby job',
      startsAt: zonedInstant('2026-12-07', 16 * 60, 'Asia/Dubai').toISOString(),
      expiresAt: zonedInstant('2026-12-07', 18 * 60, 'Asia/Dubai').toISOString()
    }), 201);
    const allowed = await owner.post(`/api/v1/services/${service.body.data.id}/assign`).set('Idempotency-Key', 'after-shift-auth').send({ driverId: dispatchDriver.body.data.id, version: submitted.body.data.version });
    expectStatus(allowed, 200);
  });

  it('approves an exceptional check-in after shift end and rejects a driver approving it', async () => {
    const owner = await ownerOf('att-p5-ex');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Ex', email: 'ex@att-p5-ex.test', password: PASSWORD, phone: '+971500004301' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('ex@att-p5-ex.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 20, 'Asia/Dubai'));
    const selfieAttachmentId = await uploadSelfie(worker);
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'ex-normal').send({ selfieAttachmentId }), 422);
    const requested = await worker.post('/api/v1/attendance/exceptions').send({ reason: 'Called back', selfieAttachmentId });
    expectStatus(requested, 201);
    expectStatus(await worker.post(`/api/v1/attendance/exceptions/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    const decided = await owner.post(`/api/v1/attendance/exceptions/${requested.body.data.id}/decide`).send({ decision: 'approved' });
    expectStatus(decided, 200);
    const session = await owner.get(`/api/v1/attendance/${decided.body.data.sessionId}`);
    expect(session.body.data.punctuality).toBe('exceptional');
  });

  it('rejects operational authorization past the company day and blocks another employee from requesting a correction', async () => {
    const owner = await ownerOf('att-p5-auth');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Auth', email: 'auth@att-p5-auth.test', password: PASSWORD, phone: '+971500004401' });
    const other = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Other', email: 'other@att-p5-auth.test', password: PASSWORD, phone: '+971500004402' });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId, other.body.data.employeeId]);
    const worker = await login('auth@att-p5-auth.test');
    const otherWorker = await login('other@att-p5-auth.test');
    expectStatus(await checkInWithSelfie(worker), 201);
    const sessionId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;
    expectStatus(await otherWorker.post(`/api/v1/attendance/${sessionId}/corrections`).send({ requestedCheckOutAt: new Date().toISOString(), reason: 'Not mine' }), 404);

    const tooLong = await owner.post('/api/v1/operational-authorizations').send({
      employeeId: driver.body.data.employeeId,
      reason: 'Too long',
      startsAt: zonedInstant('2026-12-07', 16 * 60, 'Asia/Dubai').toISOString(),
      expiresAt: zonedInstant('2026-12-08', 1 * 60, 'Asia/Dubai').toISOString()
    });
    expectStatus(tooLong, 400);
    expectStatus(await owner.post('/api/v1/operational-authorizations').send({
      employeeId: driver.body.data.employeeId,
      reason: 'Same day',
      startsAt: zonedInstant('2026-12-07', 16 * 60, 'Asia/Dubai').toISOString(),
      expiresAt: zonedInstant('2026-12-07', 18 * 60, 'Asia/Dubai').toISOString()
    }), 201);
  });
});
