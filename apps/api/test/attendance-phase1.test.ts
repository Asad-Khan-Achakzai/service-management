import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { AuditLog } from '../src/core/audit/audit.model';
import { assignAlwaysOpenShift, checkOutWithKey, uploadSelfie } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD });
  expectStatus(res, 200);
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
  return login(`owner@${slug}.test`);
}

function companyToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function minutesNow(): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  return Number(parts.find(part => part.type === 'hour')?.value ?? 0) * 60 + Number(parts.find(part => part.type === 'minute')?.value ?? 0);
}

describe('attendance phase 1', () => {
  it('keeps late after check-out, replays idempotent check-in, and writes audit', async () => {
    const owner = await ownerOf('att-p1-late');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Late Driver',
      email: 'late@att-p1-late.test',
      password: PASSWORD,
      phone: '+971500000101'
    });
    expectStatus(driver, 201);
    const now = minutesNow();
    const startMinutes = Math.max(0, now - 90);
    const shift = await owner.post('/api/v1/shifts').send({
      name: 'Morning',
      startMinutes,
      endMinutes: Math.min(1439, startMinutes + 480),
      graceMinutes: 0
    });
    expectStatus(shift, 201);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: companyToday()
    }), 201);

    const worker = await login('late@att-p1-late.test');
    const selfieId = await uploadSelfie(worker);
    const body = { lat: 25.2, lng: 55.27, accuracy: 12, selfieAttachmentId: selfieId };
    const first = await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'late-checkin-1').send(body);
    expectStatus(first, 201);
    expect(first.body.data.lateMinutes).toBeGreaterThan(0);

    const replay = await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'late-checkin-1').send(body);
    expectStatus(replay, 201);
    expect(replay.body.data.id).toBe(first.body.data.id);

    const secondSelfie = await uploadSelfie(worker);
    const duplicate = await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'late-checkin-2').send({ selfieAttachmentId: secondSelfie });
    expectStatus(duplicate, 422);

    const listed = await owner.get('/api/v1/attendance');
    expectStatus(listed, 200);
    const sessionId = listed.body.data[0].id as string;
    const checkedOut = await checkOutWithKey(worker, 'late-checkout-1');
    expectStatus(checkedOut, 200);
    expect(checkedOut.body.data.result).toBe('late');
    expect(checkedOut.body.data.lateMinutes).toBeGreaterThan(0);

    const after = await owner.get('/api/v1/attendance');
    expect(after.body.data[0].result).toBe('late');
    expect(after.body.data[0].open).toBe(false);

    const replayOut = await checkOutWithKey(worker, 'late-checkout-1');
    expectStatus(replayOut, 200);
    expect(replayOut.body.data.id).toBe(checkedOut.body.data.id);

    const audits = await AuditLog.find({ action: { $in: ['attendance.check_in', 'attendance.check_out'] }, entityId: sessionId }).lean();
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects a second driver reading a selfie and a caller without attendance.view', async () => {
    const owner = await ownerOf('att-p1-acl');
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'A Driver', email: 'a@att-p1-acl.test', password: PASSWORD, phone: '+971500000201' });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'B Driver', email: 'b@att-p1-acl.test', password: PASSWORD, phone: '+971500000202' });
    expectStatus(first, 201);
    expectStatus(second, 201);
    const workerA = await login('a@att-p1-acl.test');
    const workerB = await login('b@att-p1-acl.test');
    const selfieId = await uploadSelfie(workerA);
    expectStatus(await workerA.get(`/api/v1/files/${selfieId}`), 200);
    expectStatus(await workerB.get(`/api/v1/files/${selfieId}`), 404);
    expectStatus(await owner.get(`/api/v1/files/${selfieId}`), 200);
    expectStatus(await workerB.get('/api/v1/attendance'), 403);
  });

  it('rejects concurrent check-in, missing GPS accuracy, and missing idempotency key', async () => {
    const owner = await ownerOf('att-p1-race');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Race Driver', email: 'race@att-p1-race.test', password: PASSWORD, phone: '+971500000301' });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('race@att-p1-race.test');
    expectStatus(await worker.post('/api/v1/driver/check-in').send({}), 400);

    expectStatus(await owner.patch('/api/v1/company/policies').send({ requireGps: true }), 200);
    const selfieId = await uploadSelfie(worker);
    const missingAccuracy = await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'gps-missing-accuracy').send({
      lat: 25.2,
      lng: 55.27,
      selfieAttachmentId: selfieId
    });
    expectStatus(missingAccuracy, 400);

    expectStatus(await owner.patch('/api/v1/company/policies').send({ requireGps: false }), 200);
    const selfieA = await uploadSelfie(worker);
    const selfieB = await uploadSelfie(worker);
    const [one, two] = await Promise.all([
      worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'race-a').send({ selfieAttachmentId: selfieA }),
      worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'race-b').send({ selfieAttachmentId: selfieB })
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    const open = await owner.get('/api/v1/attendance');
    expect(open.body.data.filter((row: { open: boolean }) => row.open)).toHaveLength(1);
  });
});
