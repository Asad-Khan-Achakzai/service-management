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

async function setupDriver(slug: string) {
  const owner = await ownerOf(slug);
  const seeded = await owner.post('/api/v1/catalogue/seed').send({});
  const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
  const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: `+9715${Math.floor(Math.random() * 1e8)}` });
  const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: `T ${Math.floor(Math.random() * 90000 + 10000)}` });
  const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: `sami@${slug}.test`, password: PASSWORD });
  expectStatus(driver, 201);
  await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
  const worker = await login(`sami@${slug}.test`);
  expectStatus(await checkInWithSelfie(worker), 201);
  return { owner, worker, tyre, customer: customer.body.data, vehicle: vehicle.body.data, driver: driver.body.data };
}

async function offerJob(ctx: Awaited<ReturnType<typeof setupDriver>>, key: string) {
  const created = await ctx.owner.post('/api/v1/services/intake').set('Idempotency-Key', key).set('Assignment-Idempotency-Key', `${key}-assign`).send({
    intent: 'assign',
    serviceTypeId: ctx.tyre.id,
    customerId: ctx.customer.id,
    customerVehicleId: ctx.vehicle.id,
    location: { address: 'Marina Walk', lat: 25.08, lng: 55.14 },
    driverId: ctx.driver.id
  });
  expectStatus(created, 201);
  const detail = await ctx.owner.get(`/api/v1/services/${created.body.data.serviceId}`);
  const assignment = detail.body.data.assignments.find((row: { state: string }) => row.state === 'offered');
  return { serviceId: created.body.data.serviceId as string, assignmentId: assignment.id as string, version: detail.body.data.version as number };
}

async function acceptJob(ctx: Awaited<ReturnType<typeof setupDriver>>, key: string) {
  const offered = await offerJob(ctx, key);
  expectStatus(await ctx.worker.post(`/api/v1/driver/assignments/${offered.assignmentId}/respond`).send({ decision: 'accepted' }), 200);
  return offered;
}

async function advanceTo(ctx: Awaited<ReturnType<typeof setupDriver>>, serviceId: string, stops: string[]) {
  for (const to of stops) {
    const detail = await ctx.owner.get(`/api/v1/services/${serviceId}`);
    expectStatus(await ctx.worker.post(`/api/v1/driver/services/${serviceId}/advance`).send({ to, version: detail.body.data.version }), 200);
  }
}

describe('service-only tracking', () => {
  it('does not start tracking for offers, starts on accept, and ignores idle heartbeats', async () => {
    const ctx = await setupDriver('trk-offer');
    const offered = await offerJob(ctx, 'offer-1');
    expectStatus(await ctx.worker.get('/api/v1/driver/tracking-state'), 200);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('off');
    const idleBeat = await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 10, clientPointId: 'idle-1' });
    expectStatus(idleBeat, 200);
    expect(idleBeat.body.data.accepted).toBe(false);
    expect((await ctx.owner.get('/api/v1/presence')).body.data).toEqual([]);

    expectStatus(await ctx.worker.post(`/api/v1/driver/assignments/${offered.assignmentId}/respond`).send({ decision: 'rejected', reason: 'Busy' }), 200);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('off');

    const accepted = await acceptJob(ctx, 'offer-2');
    const state = await ctx.worker.get('/api/v1/driver/tracking-state');
    expect(state.body.data.trackingMode).toBe('service');
    expect(state.body.data.activeServices).toHaveLength(1);
    const beat = await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.081, lng: 55.141, accuracy: 8, clientPointId: 'live-1' });
    expectStatus(beat, 200);
    expect(beat.body.data.accepted).toBe(true);
    const presence = await ctx.owner.get('/api/v1/presence');
    expect(presence.body.data).toHaveLength(1);
    expect(presence.body.data[0].driverId).toBe(ctx.driver.id);
    expect(presence.body.data[0].activeServices[0].id).toBe(accepted.serviceId);
  });

  it('keeps tracking across checkout and one of two active services, then stops after the last', async () => {
    const ctx = await setupDriver('trk-multi');
    expectStatus(await ctx.owner.patch(`/api/v1/drivers/${ctx.driver.id}/capacity`).send({ maxLiveServices: 2 }), 200);
    const first = await acceptJob(ctx, 'multi-a');
    const second = await acceptJob(ctx, 'multi-b');
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.activeServices).toHaveLength(2);

    expectStatus(await checkOutWithKey(ctx.worker), 200);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('service');
    expectStatus(await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 9, clientPointId: 'after-checkout' }), 200);

    await advanceTo(ctx, first.serviceId, ['en_route', 'arrived', 'in_progress']);
    const firstDetail = await ctx.owner.get(`/api/v1/services/${first.serviceId}`);
    expectStatus(await ctx.worker.post(`/api/v1/driver/services/${first.serviceId}/complete`).set('Idempotency-Key', 'complete-a').send({ version: firstDetail.body.data.version, payments: [] }), 200);
    const afterOne = await ctx.worker.get('/api/v1/driver/tracking-state');
    expect(afterOne.body.data.trackingMode).toBe('service');
    expect(afterOne.body.data.activeServices.map((row: { id: string }) => row.id)).toEqual([second.serviceId]);

    await advanceTo(ctx, second.serviceId, ['en_route', 'arrived', 'in_progress']);
    const secondDetail = await ctx.owner.get(`/api/v1/services/${second.serviceId}`);
    expectStatus(await ctx.worker.post(`/api/v1/driver/services/${second.serviceId}/complete`).set('Idempotency-Key', 'complete-b').send({ version: secondDetail.body.data.version, payments: [] }), 200);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('off');
    expect((await ctx.owner.get('/api/v1/presence')).body.data).toEqual([]);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingSessionId).toBeNull();
  });

  it('associates delayed points with the services active at capture time', async () => {
    const ctx = await setupDriver('trk-delay');
    const first = await acceptJob(ctx, 'delay-a');
    const capturedAt = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 20));
    const detail = await ctx.owner.get(`/api/v1/services/${first.serviceId}`);
    expectStatus(await ctx.owner.post(`/api/v1/services/${first.serviceId}/cancel`).send({ version: detail.body.data.version, reason: 'Switch job' }), 200);

    const second = await acceptJob(ctx, 'delay-b');
    const delayed = await ctx.worker.post('/api/v1/driver/heartbeats').send({
      points: [{ lat: 25.09, lng: 55.15, accuracy: 12, recordedAt: capturedAt, clientPointId: 'delayed-a', sequence: 1 }]
    });
    expectStatus(delayed, 200);
    expect(delayed.body.data.results[0].accepted).toBe(true);

    const historyA = await ctx.owner.get(`/api/v1/drivers/${ctx.driver.id}/locations?serviceId=${first.serviceId}`);
    const historyB = await ctx.owner.get(`/api/v1/drivers/${ctx.driver.id}/locations?serviceId=${second.serviceId}`);
    expect(historyA.body.data.some((row: { clientPointId: string }) => row.clientPointId === 'delayed-a')).toBe(true);
    expect(historyB.body.data.some((row: { clientPointId: string }) => row.clientPointId === 'delayed-a')).toBe(false);
    expect(historyA.body.data.find((row: { clientPointId: string }) => row.clientPointId === 'delayed-a').serviceIds).toEqual([first.serviceId]);
  });

  it('flags teleport points, keeps stationary heartbeats live, and blocks logout during a service', async () => {
    const ctx = await setupDriver('trk-health');
    await acceptJob(ctx, 'health-1');
    expectStatus(await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 8, clientPointId: 'pin-1' }), 200);
    const teleport = await ctx.worker.post('/api/v1/driver/heartbeat').send({
      lat: 26.5,
      lng: 56.5,
      accuracy: 8,
      recordedAt: new Date().toISOString(),
      clientPointId: 'tele-1'
    });
    expectStatus(teleport, 200);
    expect(teleport.body.data.qualityFlag).toBe('teleport_suspect');
    const flagged = await ctx.owner.get(`/api/v1/drivers/${ctx.driver.id}/locations?includeFlagged=1`);
    expect(flagged.body.data.some((row: { clientPointId: string; qualityFlag: string }) => row.clientPointId === 'tele-1' && row.qualityFlag === 'teleport_suspect')).toBe(true);
    const clean = await ctx.owner.get(`/api/v1/drivers/${ctx.driver.id}/locations`);
    expect(clean.body.data.some((row: { clientPointId: string }) => row.clientPointId === 'tele-1')).toBe(false);

    expectStatus(await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 8, clientPointId: 'pin-2' }), 200);
    const presence = await ctx.owner.get('/api/v1/presence');
    expect(presence.body.data[0].freshness).toBe('live');
    expect(presence.body.data[0].location.lat).toBe(25.08);

    const blocked = await ctx.worker.post('/api/v1/auth/logout').send({});
    expect(blocked.status).toBe(409);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('service');
  });

  it('enforces default capacity, isolates tenants, and survives duplicate requests', async () => {
    const ctx = await setupDriver('trk-sec');
    await acceptJob(ctx, 'sec-1');
    const secondOffer = await ctx.owner.post('/api/v1/services/intake').set('Idempotency-Key', 'sec-2').set('Assignment-Idempotency-Key', 'sec-2-assign').send({
      intent: 'assign',
      serviceTypeId: ctx.tyre.id,
      customerId: ctx.customer.id,
      customerVehicleId: ctx.vehicle.id,
      location: { address: 'Marina Walk', lat: 25.08, lng: 55.14 },
      driverId: ctx.driver.id
    });
    expect(secondOffer.body.data.assignmentResult).toBe('driver_unavailable');

    const duplicate = await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 8, clientPointId: 'dup-1' });
    expectStatus(duplicate, 200);
    const replay = await ctx.worker.post('/api/v1/driver/heartbeat').send({ lat: 25.08, lng: 55.14, accuracy: 8, clientPointId: 'dup-1' });
    expect(replay.body.data.duplicate).toBe(true);

    const other = await ownerOf('trk-other');
    expect((await other.get('/api/v1/presence')).body.data).toEqual([]);
    const stolen = await other.get(`/api/v1/drivers/${ctx.driver.id}/locations`);
    expect(stolen.body.data).toEqual([]);

    const again = await ctx.worker.get('/api/v1/driver/tracking-state');
    expect(again.body.data.trackingSessionId).toBeTruthy();
    expect((await ctx.owner.get('/api/v1/presence')).body.data).toHaveLength(1);
  });

  it('serializes concurrent accepts when capacity allows two services', async () => {
    const ctx = await setupDriver('trk-race');
    expectStatus(await ctx.owner.patch(`/api/v1/drivers/${ctx.driver.id}/capacity`).send({ maxLiveServices: 2 }), 200);
    const first = await offerJob(ctx, 'race-a');
    const second = await offerJob(ctx, 'race-b');
    const [a, b] = await Promise.all([
      ctx.worker.post(`/api/v1/driver/assignments/${first.assignmentId}/respond`).send({ decision: 'accepted' }),
      ctx.worker.post(`/api/v1/driver/assignments/${second.assignmentId}/respond`).send({ decision: 'accepted' })
    ]);
    expectStatus(a, 200);
    expectStatus(b, 200);
    expect((await ctx.owner.get('/api/v1/presence')).body.data).toHaveLength(1);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.activeServices).toHaveLength(2);

    const detail = await ctx.owner.get(`/api/v1/services/${first.serviceId}`);
    const [cancelled, advanced] = await Promise.all([
      ctx.owner.post(`/api/v1/services/${first.serviceId}/cancel`).send({ version: detail.body.data.version, reason: 'Race cancel' }),
      ctx.worker.post(`/api/v1/driver/services/${second.serviceId}/advance`).send({
        to: 'en_route',
        version: (await ctx.owner.get(`/api/v1/services/${second.serviceId}`)).body.data.version
      })
    ]);
    expect([200, 409]).toContain(cancelled.status);
    expect([200, 409]).toContain(advanced.status);
    expect((await ctx.owner.get('/api/v1/presence')).body.data).toHaveLength(1);
    expect((await ctx.worker.get('/api/v1/driver/tracking-state')).body.data.trackingMode).toBe('service');
  });
});
