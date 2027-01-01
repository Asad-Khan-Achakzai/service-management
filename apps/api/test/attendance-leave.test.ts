import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';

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

describe('employee leave', () => {
  it('validates leave dates, blocks overlap, and lists only the employee’s own requests', async () => {
    await createPlatformUser({ name: 'Platform', email: 'platform-att-leave@example.com', password: PASSWORD });
    const platform = await login('platform-att-leave@example.com');
    expectStatus(await platform.post('/api/v1/platform/companies').send({
      legalName: 'att-leave LLC',
      tradingName: 'att-leave',
      slug: 'att-leave',
      owner: { name: 'Olivia Owner', email: 'owner@att-leave.test', password: PASSWORD }
    }), 201);
    const owner = await login('owner@att-leave.test');
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'First', email: 'first@att-leave.test', password: PASSWORD, phone: '+971500011001' });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Second', email: 'second@att-leave.test', password: PASSWORD, phone: '+971500011002' });
    expectStatus(first, 201);
    expectStatus(second, 201);
    const worker = await login('first@att-leave.test');
    const other = await login('second@att-leave.test');

    expectStatus(await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-13-40', to: '2026-12-31' }), 400);
    expectStatus(await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-31', to: '2026-12-30' }), 400);
    const created = await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-30', to: '2026-12-31', reason: 'Trip' });
    expectStatus(created, 201);
    expectStatus(await owner.patch(`/api/v1/leave/${created.body.data.id}`).send({ status: 'approved' }), 200);
    expectStatus(await worker.post('/api/v1/leave').send({ type: 'sick', from: '2026-12-31', to: '2027-01-01' }), 422);
    expectStatus(await other.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-30', to: '2026-12-30' }), 201);

    const mine = await worker.get('/api/v1/leave/mine');
    expectStatus(mine, 200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0].from).toBe('2026-12-30');
    expect(mine.body.data[0].status).toBe('approved');
    const otherMine = await other.get('/api/v1/leave/mine');
    expect(otherMine.body.data).toHaveLength(1);
    expect(otherMine.body.data[0].id).not.toBe(created.body.data.id);
    expectStatus(await worker.get('/api/v1/leave'), 403);
    expectStatus(await owner.get('/api/v1/leave/mine'), 404);
  });
});
