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

async function login(identifier: string, _companySlug?: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({
    email: identifier,
    password: PASSWORD
  });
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
  return login(`owner@${slug}.test`, slug);
}

describe('vehicle operations', () => {
  it('runs a tyre job from catalogue snapshot through recognition without double posting', async () => {
    const owner = await ownerOf('ops');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    expectStatus(seeded, 200);
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    expect(tyre.currentVersion.version).toBe(1);

    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500000001' });
    expectStatus(customer, 201);
    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 10001', make: 'Toyota' });
    expectStatus(vehicle, 201);
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Sami Driver',
      email: 'sami@ops.test',
      password: PASSWORD,
      phone: '+971500000002'
    });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const agreement = await owner.post('/api/v1/compensation').send({
      employeeId: driver.body.data.employeeId,
      type: 'percentage',
      basisPoints: 1000,
      effectiveFrom: '2026-01-01'
    });
    expectStatus(agreement, 201);

    const created = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Sheikh Zayed Road', lat: 25.2, lng: 55.27 }
    });
    expectStatus(created, 201);
    expect(created.body.data.pricing.netMinor).toBe(8000);
    const serviceId = created.body.data.id as string;

    const republished = await owner.post('/api/v1/catalogue/types').send({
      categoryId: tyre.categoryId,
      name: 'Flat tyre repair',
      code: 'flat-tyre',
      pricing: { method: 'flat', defaultChargeMinor: 9999 }
    });
    expectStatus(republished, 201);
    const unchanged = await owner.get(`/api/v1/services/${serviceId}`);
    expect(unchanged.body.data.pricing.netMinor).toBe(8000);

    const submitted = await owner.post(`/api/v1/services/${serviceId}/submit`).send({ version: 0 });
    expectStatus(submitted, 200);
    const worker = await login('sami@ops.test', 'ops');
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'checkin-missing-selfie').send({ lat: 25.2, lng: 55.27 }), 400);
    expectStatus(await checkInWithSelfie(worker, { lat: 25.2, lng: 55.27 }), 201);
    const assigned = await owner.post(`/api/v1/services/${serviceId}/assign`).set('Idempotency-Key', 'assign-ops-1').send({ driverId: driver.body.data.id, version: submitted.body.data.version });
    expectStatus(assigned, 200);
    const accepted = await worker.post(`/api/v1/driver/assignments/${assigned.body.data.id}/respond`).send({ decision: 'accepted' });
    expectStatus(accepted, 200);

    let version = (await owner.get(`/api/v1/services/${serviceId}`)).body.data.version as number;
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      const moved = await worker.post(`/api/v1/driver/services/${serviceId}/advance`).send({ to, version });
      expectStatus(moved, 200);
      version = moved.body.data.version;
    }
    const completed = await worker.post(`/api/v1/driver/services/${serviceId}/complete`).set('Idempotency-Key', 'complete-ops-1').send({
      version,
      payments: [{ sourceKey: 'cash-1', amountMinor: 8000, method: 'cash', receiverType: 'driver' }]
    });
    expectStatus(completed, 200);
    expect(completed.body.data.service.status).toBe('pending_review');
    const verified = await owner.post(`/api/v1/services/${serviceId}/verify`).set('Idempotency-Key', 'verify-ops-1').send({ version: completed.body.data.service.version });
    expectStatus(verified, 200);
    const done = await owner.get(`/api/v1/services/${serviceId}`);
    expect(done.body.data.status).toBe('completed');
    expect(done.body.data.paymentStatus).toBe('paid');

    const trial = await owner.get('/api/v1/ledger/trial-balance');
    expectStatus(trial, 200);
    expect(trial.body.data.balanced).toBe(true);
    expect(trial.body.data.debits).toBeGreaterThan(0);

    const account = await owner.get(`/api/v1/drivers/${driver.body.data.id}/account`);
    expect(account.body.data.companyOwesMinor).toBe(800);
    expect(account.body.data.driverOwesMinor).toBe(8000);

    const again = await worker.post(`/api/v1/driver/services/${serviceId}/complete`).set('Idempotency-Key', 'complete-ops-2').send({ version: done.body.data.version, payments: [] });
    expect(again.status).toBe(409);
  });

  it('rejects invalid money, cross-company reads, field limits and unlocked partner statements', async () => {
    const owner = await ownerOf('gates');
    const other = await ownerOf('otherco');
    const tooMany = await owner.post('/api/v1/catalogue/categories').send({ name: 'Custom' });
    expectStatus(tooMany, 201);
    const fields = Array.from({ length: 26 }, (_, index) => ({ key: `f${index}`, label: `F${index}`, type: 'text' }));
    const refused = await owner.post('/api/v1/catalogue/types').send({
      categoryId: tooMany.body.data.id,
      name: 'Too many',
      code: 'too-many',
      pricing: { method: 'flat', defaultChargeMinor: 100 },
      fields
    });
    expect(refused.status).toBe(400);

    const unbalanced = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'bad-1').send({
      postingKey: 'manual:bad',
      date: '2026-12-01',
      description: 'Bad',
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: 100 },
        { accountCode: '3000', direction: 'credit', amountMinor: 90 }
      ]
    });
    expect(unbalanced.status).toBe(422);

    const posted = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'open-1').send({
      postingKey: 'manual:open',
      date: '2026-12-01',
      description: 'Opening cash',
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: 5000 },
        { accountCode: '3100', direction: 'credit', amountMinor: 5000 }
      ]
    });
    expectStatus(posted, 201);
    const replay = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'open-1').send({
      postingKey: 'manual:open',
      date: '2026-12-01',
      description: 'Opening cash',
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: 5000 },
        { accountCode: '3100', direction: 'credit', amountMinor: 5000 }
      ]
    });
    expectStatus(replay, 201);
    expect(replay.body.data.id).toBe(posted.body.data.id);

    const duplicate = await owner.post('/api/v1/ledger/journals').set('Idempotency-Key', 'open-2').send({
      postingKey: 'manual:open',
      date: '2026-12-01',
      description: 'Opening cash again',
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: 5000 },
        { accountCode: '3100', direction: 'credit', amountMinor: 5000 }
      ]
    });
    expect(duplicate.status).toBe(409);

    const partner = await owner.post('/api/v1/partners').send({ name: 'Partner A', basisPoints: 200 });
    expectStatus(partner, 201);
    const early = await owner.post(`/api/v1/partners/${partner.body.data.id}/statements`).send({ period: '2026-12' });
    expect(early.status).toBe(422);
    expectStatus(await owner.post('/api/v1/ledger/periods/2026-12/lock').send({}), 200);
    const statement = await owner.post(`/api/v1/partners/${partner.body.data.id}/statements`).send({ period: '2026-12' });
    expectStatus(statement, 201);
    expect(statement.body.data.amountMinor).toBe(0);

    const hidden = await other.get('/api/v1/customers');
    expectStatus(hidden, 200);
    expect(hidden.body.data).toEqual([]);
    const foreign = await other.get(`/api/v1/partners/${partner.body.data.id}/statements`);
    expect([404, 405]).toContain(foreign.status);

    const vehicle = await owner.post('/api/v1/fleet/vehicles').send({ name: 'Van 1', registration: 'A 12345' });
    expectStatus(vehicle, 201);
    expectStatus(await owner.post(`/api/v1/fleet/vehicles/${vehicle.body.data.id}/incidents`).send({ description: 'Mirror cracked', severity: 'low' }), 201);
    const category = await owner.post('/api/v1/expense-categories').send({ name: 'Rent', ledgerCode: '6100' });
    expectStatus(category, 201);
    expectStatus(
      await owner.post('/api/v1/recurring-expenses').send({ categoryId: category.body.data.id, amountMinor: 250000, description: 'Office rent', dayOfMonth: 1 }),
      201
    );
  });

  it('reads and updates a customer without exposing another company', async () => {
    const owner = await ownerOf('cust');
    const created = await owner.post('/api/v1/customers').send({ name: 'Noura', phone: '+971500000099', address: 'Marina' });
    expectStatus(created, 201);
    const id = created.body.data.id as string;
    expectStatus(await owner.post(`/api/v1/customers/${id}/vehicles`).send({ plate: 'D 20001', make: 'Toyota', model: 'Corolla' }), 201);
    const detail = await owner.get(`/api/v1/customers/${id}`);
    expectStatus(detail, 200);
    expect(detail.body.data.address).toBe('Marina');
    expect(detail.body.data.vehicles).toHaveLength(1);
    expect(detail.body.data.vehicles[0].plate).toBe('D 20001');
    const updated = await owner.patch(`/api/v1/customers/${id}`).send({ name: 'Noura Ali', notes: 'Prefers morning calls' });
    expectStatus(updated, 200);
    expect(updated.body.data.name).toBe('Noura Ali');
    expect(updated.body.data.notes).toBe('Prefers morning calls');
    const other = await ownerOf('custb');
    expectStatus(await other.get(`/api/v1/customers/${id}`), 404);
    expectStatus(await other.patch(`/api/v1/customers/${id}`).send({ name: 'Stolen' }), 404);
  });

  it('reads and updates drivers, fleet, assets and partners inside the company', async () => {
    const owner = await ownerOf('crud');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Nabil Driver', phone: '+971500000111' });
    expectStatus(driver, 201);
    const driverId = driver.body.data.id as string;
    expectStatus(await owner.get(`/api/v1/drivers/${driverId}`), 200);
    const driverUpdated = await owner.patch(`/api/v1/drivers/${driverId}`).send({ name: 'Nabil Updated', licenceNumber: 'DXB-1' });
    expectStatus(driverUpdated, 200);
    expect(driverUpdated.body.data.name).toBe('Nabil Updated');
    expect(driverUpdated.body.data.licenceNumber).toBe('DXB-1');

    const vehicle = await owner.post('/api/v1/fleet/vehicles').send({ name: 'Van 1', registration: 'A 10001', make: 'Toyota' });
    expectStatus(vehicle, 201);
    const vehicleId = vehicle.body.data.id as string;
    const vehicleUpdated = await owner.patch(`/api/v1/fleet/vehicles/${vehicleId}`).send({ name: 'Van 1A', model: 'Hiace' });
    expectStatus(vehicleUpdated, 200);
    expect(vehicleUpdated.body.data.name).toBe('Van 1A');
    expect((await owner.get(`/api/v1/fleet/vehicles/${vehicleId}`)).body.data.model).toBe('Hiace');

    const asset = await owner.post('/api/v1/assets').send({ categoryName: 'Tools', tag: 'TL-1', name: 'Jack' });
    expectStatus(asset, 201);
    const assetId = asset.body.data.id as string;
    const assetUpdated = await owner.patch(`/api/v1/assets/${assetId}`).send({ name: 'Floor jack' });
    expectStatus(assetUpdated, 200);
    expect(assetUpdated.body.data.name).toBe('Floor jack');

    const partner = await owner.post('/api/v1/partners').send({ name: 'Harbour Partner', basisPoints: 200 });
    expectStatus(partner, 201);
    const partnerId = partner.body.data.id as string;
    const partnerUpdated = await owner.patch(`/api/v1/partners/${partnerId}`).send({ name: 'Harbour Partner LLC' });
    expectStatus(partnerUpdated, 200);
    expect(partnerUpdated.body.data.name).toBe('Harbour Partner LLC');

    const other = await ownerOf('crudb');
    expectStatus(await other.get(`/api/v1/drivers/${driverId}`), 404);
    expectStatus(await other.patch(`/api/v1/fleet/vehicles/${vehicleId}`).send({ name: 'Stolen' }), 404);
    expectStatus(await other.get(`/api/v1/assets/${assetId}`), 404);
    expectStatus(await other.patch(`/api/v1/partners/${partnerId}`).send({ name: 'Stolen' }), 404);
  });

  it('shows a manager the operational dashboard without ledger totals', async () => {
    const owner = await ownerOf('dash');
    const roles = await owner.get('/api/v1/roles');
    expectStatus(roles, 200);
    const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({
      name: 'Dana Manager',
      email: 'dana@dash.test',
      roleId: managerRole.id
    });
    expectStatus(invited, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: invited.body.data.devToken,
        name: 'Dana Manager',
        password: PASSWORD
      }),
      200
    );
    const manager = await login('dana@dash.test', 'dash');
    const dashboard = await manager.get('/api/v1/dashboard');
    expectStatus(dashboard, 200);
    expect(dashboard.body.data.trialBalance).toBeUndefined();
    expect(dashboard.body.data.driverBalances).toBeUndefined();
    expect(dashboard.body.data).toHaveProperty('dispatchableDrivers');
    expectStatus(await manager.get('/api/v1/ledger/trial-balance'), 403);
    expectStatus(await manager.post('/api/v1/platform/companies').send({}), 403);
  });
});
