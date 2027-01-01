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

describe('attendance roster', () => {
  it('includes every active employee and keeps primary counts mutually exclusive', async () => {
    const owner = await ownerOf('att-roster');
    const present = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Present', email: 'present@att-roster.test', password: PASSWORD, phone: '+971500007001' });
    const waiting = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Waiting', email: 'waiting@att-roster.test', password: PASSWORD, phone: '+971500007002' });
    const free = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Free', email: 'free@att-roster.test', password: PASSWORD, phone: '+971500007003' });
    const late = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Late', email: 'late@att-roster.test', password: PASSWORD, phone: '+971500007004' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [present.body.data.employeeId, waiting.body.data.employeeId, late.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const presentWorker = await login('present@att-roster.test');
    const lateWorker = await login('late@att-roster.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 8 * 60, ZONE));
    expectStatus(await presentWorker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'roster-present').send({ selfieAttachmentId: await uploadSelfie(presentWorker) }), 201);
    setAttendanceClock(() => zonedInstant('2026-12-07', 8 * 60 + 20, ZONE));
    expectStatus(await lateWorker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'roster-late').send({ selfieAttachmentId: await uploadSelfie(lateWorker) }), 201);

    const summary = await owner.get('/api/v1/attendance/summary?date=2026-12-07');
    expectStatus(summary, 200);
    const rows = summary.body.data.rows as Array<{ employeeId: string; employeeName: string; dayStatus: string; punctuality: string | null; shiftName: string | null; flags: string[] }>;
    expect(rows).toHaveLength(4);
    expect(rows.map(row => row.employeeName).sort()).toEqual(['Free', 'Late', 'Present', 'Waiting']);
    const primary = ['present', 'approved_leave', 'unassigned', 'day_off', 'not_started', 'not_checked_in', 'absent'];
    const primaryTotal = primary.reduce((sum, key) => sum + (summary.body.data.counts[key] ?? 0), 0);
    expect(primaryTotal).toBe(4);
    expect(summary.body.data.counts.present).toBe(2);
    expect(summary.body.data.counts.late).toBe(1);
    expect(summary.body.data.counts.late).toBeLessThanOrEqual(summary.body.data.counts.present);
    expect(summary.body.data.counts.not_checked_in).toBe(1);
    expect(summary.body.data.counts.unassigned).toBe(1);
    expect(rows.find(row => row.employeeId === waiting.body.data.employeeId)?.dayStatus).toBe('not_checked_in');
    expect(rows.find(row => row.employeeId === free.body.data.employeeId)?.dayStatus).toBe('unassigned');
    expect(rows.find(row => row.employeeId === late.body.data.employeeId)?.flags).toContain('late');
    expect(rows.find(row => row.employeeId === present.body.data.employeeId)?.shiftName).toBe('Day');

    const filtered = await owner.get(`/api/v1/attendance/summary?date=2026-12-07&status=absent`);
    expectStatus(filtered, 200);
    expect(filtered.body.data.rows.every((row: { dayStatus: string }) => row.dayStatus === 'absent')).toBe(true);

    const otherDay = await owner.get('/api/v1/attendance/summary?date=2026-12-08');
    expectStatus(otherDay, 200);
    expect(otherDay.body.data.date).toBe('2026-12-08');
    expect(otherDay.body.data.counts.present).toBe(0);

    expectStatus(await presentWorker.get('/api/v1/attendance/summary?date=2026-12-07'), 403);
  });
});
