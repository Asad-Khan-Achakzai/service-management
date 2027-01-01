import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { assignAlwaysOpenShift, checkInWithSelfie } from './helpers';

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
  expectStatus(
    await platform.post('/api/v1/platform/companies').send({
      legalName: `${slug} LLC`,
      tradingName: slug,
      slug,
      owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
    }),
    201
  );
  return login(`owner@${slug}.test`);
}

async function statement(owner: Awaited<ReturnType<typeof login>>, code: string) {
  const res = await owner.get(`/api/v1/ledger/accounts/${code}`);
  expectStatus(res, 200);
  return res.body.data.lines as Array<{ direction: string; amountMinor: number }>;
}

function net(lines: Array<{ direction: string; amountMinor: number }>, direction: 'debit' | 'credit') {
  return lines.filter(line => line.direction === direction).reduce((sum, line) => sum + line.amountMinor, 0);
}

describe('ledger scenarios', () => {
  it('posts driver cash, recognition, retained tip, settlement tips, and carried loss', async () => {
    const owner = await ownerOf('ledg');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'tyre-replacement');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500000031' });
    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 40001' });
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@ledg.test', password: PASSWORD });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    expectStatus(
      await owner.post('/api/v1/compensation').send({
        employeeId: driver.body.data.employeeId,
        type: 'percentage',
        basisPoints: 1000,
        effectiveFrom: '2026-01-01'
      }),
      201
    );
    const created = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    expectStatus(created, 201);
    expect(created.body.data.pricing.netMinor).toBe(15000);
    const serviceId = created.body.data.id as string;
    const submitted = await owner.post(`/api/v1/services/${serviceId}/submit`).send({ version: 0 });
    const worker = await login('sami@ledg.test');
    expectStatus(await checkInWithSelfie(worker), 201);
    const assigned = await owner.post(`/api/v1/services/${serviceId}/assign`).set('Idempotency-Key', 'assign-ledg').send({
      driverId: driver.body.data.id,
      version: submitted.body.data.version
    });
    expectStatus(assigned, 200);
    expectStatus(await worker.post(`/api/v1/driver/assignments/${assigned.body.data.id}/respond`).send({ decision: 'accepted' }), 200);
    let version = (await owner.get(`/api/v1/services/${serviceId}`)).body.data.version as number;
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      const moved = await worker.post(`/api/v1/driver/services/${serviceId}/advance`).send({ to, version });
      expectStatus(moved, 200);
      version = moved.body.data.version;
    }
    const completed = await worker.post(`/api/v1/driver/services/${serviceId}/complete`).set('Idempotency-Key', 'complete-ledg').send({
      version,
      payments: [{ sourceKey: 'cash-ledg', amountMinor: 15000, method: 'cash', receiverType: 'driver' }],
      tips: [{ sourceKey: 'tip-held', amountMinor: 5000, custody: 'company_held' }]
    });
    expectStatus(completed, 200);
    expect(net(await statement(owner, '1110'), 'debit')).toBe(15000);
    expect(net(await statement(owner, '2000'), 'credit')).toBe(15000);
    expect(net(await statement(owner, '2120'), 'credit')).toBe(5000);

    const verified = await owner.post(`/api/v1/services/${serviceId}/verify`).set('Idempotency-Key', 'verify-ledg').send({
      version: completed.body.data.service.version
    });
    expectStatus(verified, 200);
    expect(net(await statement(owner, '4000'), 'credit')).toBe(15000);
    expect(net(await statement(owner, '2100'), 'credit')).toBe(1500);

    const refund = await owner.post(`/api/v1/services/${serviceId}/refunds`).send({ amountMinor: 1000 });
    expectStatus(refund, 201);

    const account = await owner.get(`/api/v1/drivers/${driver.body.data.id}/account`);
    const openItems = account.body.data.items.filter((item: { status: string }) => item.status === 'open') as Array<{ id: string; kind: string }>;
    const payoutIds = openItems.filter(item => item.kind === 'commission' || item.kind === 'tip_payable').map(item => item.id);
    const settlement = await owner.post('/api/v1/settlements').send({ driverId: driver.body.data.id, openItemIds: payoutIds });
    expectStatus(settlement, 201);
    expect((await owner.post(`/api/v1/settlements/${settlement.body.data.id}/decide`).send({ decision: 'approved' })).status).toBe(403);
    const secondOwner = await owner.post('/api/v1/owners').send({ name: 'Second Owner', email: 'owner2@ledg.test', password: PASSWORD });
    expectStatus(secondOwner, 201);
    const approver = await login('owner2@ledg.test');
    expectStatus(await approver.post(`/api/v1/settlements/${settlement.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    expectStatus(await approver.post(`/api/v1/settlements/${settlement.body.data.id}/post`).send({}), 200);
    expect(net(await statement(owner, '2100'), 'debit')).toBe(1500);
    expect(net(await statement(owner, '2120'), 'debit')).toBe(5000);
    const roles = await owner.get('/api/v1/roles');
    const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
    expect(managerRole).toBeTruthy();

    const other = await ownerOf('ledg2');
    const foreign = await other.get('/api/v1/ledger/accounts/1110');
    expectStatus(foreign, 200);
    expect(foreign.body.data.lines).toEqual([]);

    const loss = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'loss-1').send({
      postingKey: 'manual:loss',
      date: '2026-11-15',
      description: 'Period loss',
      lines: [
        { accountCode: '5990', direction: 'debit', amountMinor: 100000 },
        { accountCode: '1000', direction: 'credit', amountMinor: 100000 }
      ]
    });
    expectStatus(loss, 201);
    const partner = await owner.post('/api/v1/partners').send({ name: 'Partner A', basisPoints: 200 });
    expectStatus(await owner.post('/api/v1/ledger/periods/2026-11/lock').send({}), 200);
    const first = await owner.post(`/api/v1/partners/${partner.body.data.id}/statements`).send({ period: '2026-11' });
    expectStatus(first, 201);
    expect((await owner.get(`/api/v1/partners/${partner.body.data.id}`)).body.data.carriedLossMinor).toBeGreaterThan(0);

    const profit = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'profit-1').send({
      postingKey: 'manual:profit',
      date: '2026-12-15',
      description: 'Period profit',
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: 40000 },
        { accountCode: '4000', direction: 'credit', amountMinor: 40000 }
      ]
    });
    expectStatus(profit, 201);
    expectStatus(await owner.post('/api/v1/ledger/periods/2026-12/lock').send({}), 200);
    const second = await owner.post(`/api/v1/partners/${partner.body.data.id}/statements`).send({ period: '2026-12' });
    expectStatus(second, 201);
    expect(second.body.data.baseMinor).toBe(0);
    expect((await owner.get(`/api/v1/partners/${partner.body.data.id}`)).body.data.carriedLossMinor).toBeGreaterThan(0);
  });
});
