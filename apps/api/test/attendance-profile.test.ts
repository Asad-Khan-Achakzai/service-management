import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { zonedInstant } from '../src/modules/ops/attendance-rules';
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
  expectStatus(await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  }), 201);
  return login(`owner@${slug}.test`);
}

afterEach(() => setAttendanceClock(null));

describe('attendance profile', () => {
  it('returns daily status for dates with no session and session evidence', async () => {
    const owner = await ownerOf('att-profile');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Profile', email: 'profile@att-profile.test', password: PASSWORD, phone: '+971500008001' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-08'
    }), 201);
    const worker = await login('profile@att-profile.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 8 * 60, ZONE));
    const selfieAttachmentId = await uploadSelfie(worker);
    const checked = await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'profile-in').send({ selfieAttachmentId, lat: 25.2, lng: 55.3, accuracy: 12 });
    expectStatus(checked, 201);
    expectStatus(await owner.post(`/api/v1/attendance/${checked.body.data.id}/force-close`).send({ reason: 'Device issue' }), 200);

    const history = await owner.get(`/api/v1/attendance/employees/${driver.body.data.employeeId}/history?from=2026-12-07&to=2026-12-08`);
    expectStatus(history, 200);
    expect(history.body.data.days).toHaveLength(2);
    expect(history.body.data.days.find((row: { date: string }) => row.date === '2026-12-07').dayStatus).toBe('present');
    expect(history.body.data.days.find((row: { date: string }) => row.date === '2026-12-08').dayStatus).not.toBe('present');
    expect(history.body.data.sessions).toHaveLength(1);

    const detail = await owner.get(`/api/v1/attendance/${checked.body.data.id}`);
    expectStatus(detail, 200);
    expect(detail.body.data.timeZone).toBe(ZONE);
    expect(detail.body.data.closeReason).toBe('Device issue');
    expect(detail.body.data.selfieAttachmentId).toBeTruthy();
    expect(detail.body.data.checkInLocation).toBeTruthy();
    expect(detail.body.data.events.some((event: { type: string }) => event.type === 'force_closed')).toBe(true);
    expectStatus(await owner.get(`/api/v1/files/${detail.body.data.selfieAttachmentId}`), 200);
    expectStatus(await worker.get(`/api/v1/files/${detail.body.data.selfieAttachmentId}`), 200);
    expectStatus(await worker.get(`/api/v1/attendance/employees/${driver.body.data.employeeId}/history?from=2026-12-07&to=2026-12-08`), 403);

    const other = await ownerOf('att-profile-b');
    expectStatus(await other.get(`/api/v1/attendance/employees/${driver.body.data.employeeId}/history?from=2026-12-07&to=2026-12-08`), 404);
  });
});
