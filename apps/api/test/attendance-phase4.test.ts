import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { assignAlwaysOpenShift, checkInWithSelfie, checkOutWithKey, uploadSelfie } from './helpers';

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

describe('attendance phase 4', () => {
  it('returns driver history, manager summary, and authorized selfie detail', async () => {
    await createPlatformUser({ name: 'Platform', email: 'platform-att-p4@example.com', password: PASSWORD });
    const platform = await login('platform-att-p4@example.com');
    expectStatus(await platform.post('/api/v1/platform/companies').send({
      legalName: 'att-p4 LLC',
      tradingName: 'att-p4',
      slug: 'att-p4',
      owner: { name: 'Olivia Owner', email: 'owner@att-p4.test', password: PASSWORD }
    }), 201);
    const owner = await login('owner@att-p4.test');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'P4 Driver', email: 'p4@att-p4.test', password: PASSWORD, phone: '+971500003001' });
    const other = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Unassigned', email: 'free@att-p4.test', password: PASSWORD, phone: '+971500003002' });
    expectStatus(driver, 201);
    expectStatus(other, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('p4@att-p4.test');
    const checked = await checkInWithSelfie(worker);
    expectStatus(checked, 201);
    expectStatus(await checkOutWithKey(worker), 200);

    const history = await worker.get('/api/v1/driver/attendance');
    expectStatus(history, 200);
    expect(history.body.data.length).toBeGreaterThan(0);

    const summary = await owner.get('/api/v1/attendance/summary');
    expectStatus(summary, 200);
    expect(summary.body.data.rows.find((row: { employeeId: string }) => row.employeeId === other.body.data.employeeId).dayStatus).toBe('unassigned');

    const listed = await owner.get('/api/v1/attendance');
    const sessionId = listed.body.data[0].id as string;
    const detail = await owner.get(`/api/v1/attendance/${sessionId}`);
    expectStatus(detail, 200);
    expect(detail.body.data.selfieAttachmentId).toBeTruthy();
    expectStatus(await owner.get(`/api/v1/files/${detail.body.data.selfieAttachmentId}`), 200);
    const stranger = await login('free@att-p4.test');
    expectStatus(await stranger.get(`/api/v1/files/${detail.body.data.selfieAttachmentId}`), 404);
    expect(await uploadSelfie(worker)).toBeTruthy();
  });
});
