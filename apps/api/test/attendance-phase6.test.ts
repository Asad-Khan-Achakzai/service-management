import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { assignAlwaysOpenShift, checkInWithSelfie, checkOutWithKey } from './helpers';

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

describe('attendance phase 6', () => {
  it('exports report rows that match dashboard rules and marks unconfirmed hours', async () => {
    await createPlatformUser({ name: 'Platform', email: 'platform-att-p6@example.com', password: PASSWORD });
    const platform = await login('platform-att-p6@example.com');
    expectStatus(await platform.post('/api/v1/platform/companies').send({
      legalName: 'att-p6 LLC',
      tradingName: 'att-p6',
      slug: 'att-p6',
      owner: { name: 'Olivia Owner', email: 'owner@att-p6.test', password: PASSWORD }
    }), 201);
    const owner = await login('owner@att-p6.test');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Report', email: 'report@att-p6.test', password: PASSWORD, phone: '+971500005001' });
    const free = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Free', email: 'free@att-p6.test', password: PASSWORD, phone: '+971500005002' });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('report@att-p6.test');
    expectStatus(await checkInWithSelfie(worker), 201);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const summary = await owner.get(`/api/v1/attendance/summary?date=${today}`);
    const report = await owner.get(`/api/v1/attendance/reports?from=${today}&to=${today}`);
    expectStatus(report, 200);
    expect(report.body.data.unassigned).toBe(summary.body.data.counts.unassigned);
    expect(report.body.data.rows.find((row: { employeeId: string }) => row.employeeId === free.body.data.employeeId).dayStatus).toBe('unassigned');
    const csv = await owner.get(`/api/v1/attendance/reports.csv?from=${today}&to=${today}`);
    expectStatus(csv, 200);
    expect(csv.text).toContain('minutesAfterScheduledStart');
    expect(csv.text).toContain('Unconfirmed');
    expectStatus(await checkOutWithKey(worker), 200);
    const confirmed = await owner.get(`/api/v1/attendance/reports.csv?from=${today}&to=${today}`);
    expect(confirmed.text).not.toMatch(/Unconfirmed/);
    expectStatus(await worker.get(`/api/v1/attendance/reports?from=${today}&to=${today}`), 403);
  });
});
