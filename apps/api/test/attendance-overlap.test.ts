import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { zonedInstant } from '../src/modules/ops/attendance-rules';
import { uploadSelfie } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';
const DUBAI = 'Asia/Dubai';
const KARACHI = 'Asia/Karachi';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  expectStatus(await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD }), 200);
  return agent;
}

async function ownerOf(slug: string, timezone = DUBAI) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  expectStatus(await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    timezone,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  }), 201);
  return login(`owner@${slug}.test`);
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

describe('attendance overlap after incomplete close', () => {
  it('allows a later work-date check-in after auto-close and keeps hours unconfirmed', async () => {
    const owner = await ownerOf('att-ov-auto-next');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-auto-next`).send({
      name: 'Auto Next',
      email: 'auto.next@att-ov-auto-next.test',
      password: PASSWORD,
      phone: '+971500007001'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1, 2],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-08'
    }), 201);
    const worker = await login('auto.next@att-ov-auto-next.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, DUBAI).toISOString()), 201);
    const firstId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;

    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 31, DUBAI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);
    setAttendanceClock(() => zonedInstant('2026-12-07', 20 * 60 + 1, DUBAI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);
    const closed = await owner.get(`/api/v1/attendance/${firstId}`);
    expect(closed.body.data.lifecycle).toBe('auto_closed');
    expect(closed.body.data.checkOutAt).toBeFalsy();
    expect(closed.body.data.hoursStatus).toBe('unconfirmed');

    const later = await checkInAt(worker, zonedInstant('2026-12-08', 9 * 60, DUBAI).toISOString());
    expectStatus(later, 201);
    expect(later.body.data.id).not.toBe(firstId);
    expect(later.body.data.date).toBe('2026-12-08');
    const unchanged = await owner.get(`/api/v1/attendance/${firstId}`);
    expect(unchanged.body.data.lifecycle).toBe('auto_closed');
    expect(unchanged.body.data.checkOutAt).toBeFalsy();
    expect(unchanged.body.data.hoursStatus).toBe('unconfirmed');
  });

  it('rejects a same-shift check-in after force-close and allows the next work date', async () => {
    const owner = await ownerOf('att-ov-force');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-force`).send({
      name: 'Force Same',
      email: 'force.same@att-ov-force.test',
      password: PASSWORD,
      phone: '+971500007101'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1, 2],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-08'
    }), 201);
    const worker = await login('force.same@att-ov-force.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, DUBAI).toISOString()), 201);
    const sessionId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;
    setAttendanceClock(() => zonedInstant('2026-12-07', 10 * 60, DUBAI));
    expectStatus(await owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({ reason: 'Device lost' }), 200);

    const sameShift = await checkInAt(worker, zonedInstant('2026-12-07', 11 * 60, DUBAI).toISOString());
    expectStatus(sameShift, 422);
    expect(sameShift.body.error.message).toMatch(/auto-closed or force-closed attendance session without checkout/);

    const later = await checkInAt(worker, zonedInstant('2026-12-08', 9 * 60, DUBAI).toISOString());
    expectStatus(later, 201);
    expect(later.body.data.date).toBe('2026-12-08');
    const forced = await owner.get(`/api/v1/attendance/${sessionId}`);
    expect(forced.body.data.lifecycle).toBe('force_closed');
    expect(forced.body.data.checkOutAt).toBeFalsy();
  });

  it('still rejects check-in while a session is open and still allows a second session after a real checkout', async () => {
    const owner = await ownerOf('att-ov-open');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-open`).send({
      name: 'Open Then Out',
      email: 'open.out@att-ov-open.test',
      password: PASSWORD,
      phone: '+971500007201'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('open.out@att-ov-open.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 8 * 60, DUBAI).toISOString()), 201);
    const blocked = await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, DUBAI).toISOString());
    expectStatus(blocked, 422);
    expect(blocked.body.error.message).toMatch(/already has an open attendance session/);
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-07', 10 * 60, DUBAI).toISOString(), 'ov-out-1'), 200);
    const second = await checkInAt(worker, zonedInstant('2026-12-07', 11 * 60, DUBAI).toISOString());
    expectStatus(second, 201);
    expect(second.body.data.date).toBe('2026-12-07');
  });

  it('allows the next Asia/Karachi night shift after an auto-closed missing checkout', async () => {
    const owner = await ownerOf('att-ov-kaleem', KARACHI);
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-kaleem`).send({
      name: 'Kaleem Style',
      email: 'kaleem.style@att-ov-kaleem.test',
      password: PASSWORD,
      phone: '+923000007601'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Night shift', startMinutes: 18 * 60, endMinutes: 1 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [2, 4],
      effectiveFrom: '2026-12-29',
      effectiveTo: '2026-12-31'
    }), 201);
    const worker = await login('kaleem.style@att-ov-kaleem.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-29', 19 * 60 + 38, KARACHI).toISOString()), 201);
    const firstId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;

    setAttendanceClock(() => zonedInstant('2026-12-30', 1 * 60 + 31, KARACHI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);
    setAttendanceClock(() => zonedInstant('2026-12-30', 5 * 60 + 1, KARACHI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);
    const closed = await owner.get(`/api/v1/attendance/${firstId}`);
    expect(closed.body.data.lifecycle).toBe('auto_closed');
    expect(closed.body.data.checkOutAt).toBeFalsy();
    expect(closed.body.data.hoursStatus).toBe('unconfirmed');
    expect(closed.body.data.date).toBe('2026-12-29');

    const later = await checkInAt(worker, zonedInstant('2026-12-31', 19 * 60, KARACHI).toISOString());
    expectStatus(later, 201);
    expect(later.body.data.id).not.toBe(firstId);
    expect(later.body.data.date).toBe('2026-12-31');
    const unchanged = await owner.get(`/api/v1/attendance/${firstId}`);
    expect(unchanged.body.data.lifecycle).toBe('auto_closed');
    expect(unchanged.body.data.checkOutAt).toBeFalsy();
    expect(unchanged.body.data.hoursStatus).toBe('unconfirmed');
  });

  it('keeps an 18:00-01:00 Asia/Karachi night shift on the start date after midnight', async () => {
    const owner = await ownerOf('att-ov-karachi', KARACHI);
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-karachi`).send({
      name: 'Karachi Night',
      email: 'karachi.night@att-ov-karachi.test',
      password: PASSWORD,
      phone: '+923000007301'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Night shift', startMinutes: 18 * 60, endMinutes: 1 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [4],
      effectiveFrom: '2026-12-31',
      effectiveTo: '2026-12-31'
    }), 201);
    const worker = await login('karachi.night@att-ov-karachi.test');
    const evening = await checkInAt(worker, zonedInstant('2026-12-31', 18 * 60 + 30, KARACHI).toISOString());
    expectStatus(evening, 201);
    expect(evening.body.data.date).toBe('2026-12-31');
    expect(evening.body.data.shiftSnapshot.scheduledStartAt).toBe(zonedInstant('2026-12-31', 18 * 60, KARACHI).toISOString());
    expect(evening.body.data.shiftSnapshot.scheduledEndAt).toBe(zonedInstant('2027-01-01', 1 * 60, KARACHI).toISOString());
    expectStatus(await checkOutAt(worker, zonedInstant('2026-12-31', 20 * 60, KARACHI).toISOString(), 'karachi-out'), 200);

    const afterMidnight = await checkInAt(worker, zonedInstant('2027-01-01', 30, KARACHI).toISOString());
    expectStatus(afterMidnight, 201);
    expect(afterMidnight.body.data.date).toBe('2026-12-31');
  });

  it('allows only one concurrent later-shift check-in after auto-close', async () => {
    const owner = await ownerOf('att-ov-race');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-race`).send({
      name: 'Race Later',
      email: 'race.later@att-ov-race.test',
      password: PASSWORD,
      phone: '+971500007401'
    });
    expectStatus(driver, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1, 2],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-08'
    }), 201);
    const worker = await login('race.later@att-ov-race.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, DUBAI).toISOString()), 201);
    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 31, DUBAI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);
    setAttendanceClock(() => zonedInstant('2026-12-07', 20 * 60 + 1, DUBAI));
    expectStatus(await owner.post('/api/v1/attendance/closeout').send({}), 200);

    setAttendanceClock(() => zonedInstant('2026-12-08', 9 * 60, DUBAI));
    const selfieA = await uploadSelfie(worker);
    const selfieB = await uploadSelfie(worker);
    const [one, two] = await Promise.all([
      worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'ov-race-a').send({ selfieAttachmentId: selfieA }),
      worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'ov-race-b').send({ selfieAttachmentId: selfieB })
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    const listed = await owner.get('/api/v1/attendance');
    expect(listed.body.data.filter((row: { open: boolean }) => row.open)).toHaveLength(1);
  });

  it('checks in against the login employee record rather than another driver', async () => {
    const owner = await ownerOf('att-ov-identity');
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-id-a`).send({
      name: 'Identity A',
      email: 'identity.a@att-ov-identity.test',
      password: PASSWORD,
      phone: '+971500007501'
    });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-id-b`).send({
      name: 'Identity B',
      email: 'identity.b@att-ov-identity.test',
      password: PASSWORD,
      phone: '+971500007502'
    });
    expectStatus(first, 201);
    expectStatus(second, 201);
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [first.body.data.employeeId, second.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const worker = await login('identity.a@att-ov-identity.test');
    expectStatus(await checkInAt(worker, zonedInstant('2026-12-07', 9 * 60, DUBAI).toISOString()), 201);
    const listed = await owner.get('/api/v1/attendance');
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].employeeId).toBe(first.body.data.employeeId);
    expect(listed.body.data[0].employeeId).not.toBe(second.body.data.employeeId);
  });
});
