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

describe('service lifecycle contracts', () => {
  it('enforces vehicle, intake idempotency, cancel release, and next-step advance', async () => {
    const owner = await ownerOf('life');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500000021' });
    const missingVehicle = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      location: { address: 'Marina' }
    });
    expect(missingVehicle.status).toBe(400);

    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 30001' });
    expectStatus(vehicle, 201);
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@life.test', password: PASSWORD });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('sami@life.test');
    expectStatus(await checkInWithSelfie(worker), 201);

    const body = {
      intent: 'assign',
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina Walk', lat: 25.08, lng: 55.14 },
      driverId: driver.body.data.id
    };
    const first = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-1').set('Assignment-Idempotency-Key', 'intake-1-assign').send(body);
    expectStatus(first, 201);
    expect(first.body.data.assignmentResult).toBe('offer_sent');
    expect(first.body.data.driverAccepted).toBe(false);
    const replay = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-1').set('Assignment-Idempotency-Key', 'intake-1-assign').send(body);
    expectStatus(replay, 201);
    expect(replay.body.data.serviceId).toBe(first.body.data.serviceId);
    const reused = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-1').set('Assignment-Idempotency-Key', 'intake-1-assign').send({ ...body, notes: 'changed' });
    expect(reused.status).toBe(409);

    const queued = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-queue').send({
      intent: 'queue',
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina Walk' }
    });
    expectStatus(queued, 201);
    expect(queued.body.data.assignmentResult).toBe('queued');

    const unavailable = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-busy').set('Assignment-Idempotency-Key', 'intake-busy-assign').send({
      ...body,
      notes: 'second job'
    });
    expectStatus(unavailable, 201);
    expect(unavailable.body.data.assignmentResult).toBe('driver_unavailable');

    const offered = await owner.get(`/api/v1/services/${first.body.data.serviceId}`);
    const cancelled = await owner.post(`/api/v1/services/${first.body.data.serviceId}/cancel`).send({ version: offered.body.data.version, reason: 'Customer left' });
    expectStatus(cancelled, 200);
    const profile = await owner.get(`/api/v1/drivers/${driver.body.data.id}`);
    expect(profile.body.data.liveServiceCount).toBe(0);

    const created = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    expectStatus(created, 201);
    const submitted = await owner.post(`/api/v1/services/${created.body.data.id}/submit`).send({ version: 0 });
    const assigned = await owner.post(`/api/v1/services/${created.body.data.id}/assign`).set('Idempotency-Key', 'assign-life').send({
      driverId: driver.body.data.id,
      version: submitted.body.data.version
    });
    expectStatus(assigned, 200);
    expectStatus(await worker.post(`/api/v1/driver/assignments/${assigned.body.data.id}/respond`).send({ decision: 'accepted' }), 200);
    const detail = await owner.get(`/api/v1/services/${created.body.data.id}`);
    const skipped = await worker.post(`/api/v1/driver/services/${created.body.data.id}/advance`).send({ to: 'cancelled', version: detail.body.data.version });
    expect(skipped.status).toBe(409);
    const completedEarly = await worker.post(`/api/v1/driver/services/${created.body.data.id}/advance`).send({ to: 'completed', version: detail.body.data.version });
    expect(completedEarly.status).toBe(409);

    const accepted = await owner.get(`/api/v1/services/${created.body.data.id}`);
    expectStatus(await owner.post(`/api/v1/services/${created.body.data.id}/cancel`).send({ version: accepted.body.data.version, reason: 'Free the driver' }), 200);

    const paged = await owner.get('/api/v1/services?limit=1');
    expectStatus(paged, 200);
    expect(paged.body.meta.hasMore).toBe(true);
    expect(paged.body.meta.nextCursor).toBeTruthy();
    const next = await owner.get(`/api/v1/services?limit=1&cursor=${encodeURIComponent(paged.body.meta.nextCursor)}&q=SRV`);
    expectStatus(next, 200);
    expect(next.body.data[0].id).not.toBe(paged.body.data[0].id);

    const draft = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'intake-draft').send({
      intent: 'draft',
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    expectStatus(draft, 201);
    expect(draft.body.data.assignmentResult).toBe('draft');

    const discounted = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' },
      discountMinor: 100
    });
    expectStatus(discounted, 201);

    const roles = await owner.get('/api/v1/roles');
    const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({ name: 'No Discount', email: 'nodisc@life.test', roleId: managerRole.id });
    expectStatus(invited, 201);
    expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'No Discount', password: PASSWORD }), 200);
    const createdRole = await owner.post('/api/v1/roles').send({ name: 'Creator', permissionKeys: ['services.create', 'services.edit'] });
    expectStatus(createdRole, 201);
    const users = await owner.get('/api/v1/users');
    const creator = users.body.data.find((user: { email: string }) => user.email === 'nodisc@life.test');
    expectStatus(await owner.post(`/api/v1/users/${creator.id}/role`).send({ roleId: createdRole.body.data.id }), 200);
    const limited = await login('nodisc@life.test');
    const denied = await limited.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' },
      discountMinor: 100
    });
    expect(denied.status).toBe(403);

    const raceCreated = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    const raceSubmitted = await owner.post(`/api/v1/services/${raceCreated.body.data.id}/submit`).send({ version: 0 });
    const secondDriver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Omar Driver', email: 'omar@life.test', password: PASSWORD });
    await assignAlwaysOpenShift(owner, [secondDriver.body.data.employeeId]);
    const omar = await login('omar@life.test');
    expectStatus(await checkInWithSelfie(omar), 201);
    const [firstAssign, secondAssign] = await Promise.all([
      owner.post(`/api/v1/services/${raceCreated.body.data.id}/assign`).set('Idempotency-Key', 'race-a').send({ driverId: driver.body.data.id, version: raceSubmitted.body.data.version }),
      owner.post(`/api/v1/services/${raceCreated.body.data.id}/assign`).set('Idempotency-Key', 'race-b').send({ driverId: secondDriver.body.data.id, version: raceSubmitted.body.data.version })
    ]);
    expect(firstAssign.status).toBe(200);
    expect(secondAssign.status).toBe(200);
    expect(firstAssign.body.data.id).toBe(secondAssign.body.data.id);
    const raced = await owner.get(`/api/v1/services/${raceCreated.body.data.id}`);
    expect(raced.body.data.assignments.filter((row: { state: string }) => row.state === 'offered' || row.state === 'accepted')).toHaveLength(1);

    const photoDriver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Photo Driver', email: 'photo@life.test', password: PASSWORD });
    await assignAlwaysOpenShift(owner, [photoDriver.body.data.employeeId]);
    const photoWorker = await login('photo@life.test');
    expectStatus(await checkInWithSelfie(photoWorker), 201);
    const photoType = await owner.post('/api/v1/catalogue/types').send({
      categoryId: seeded.body.data.categories[0].id,
      name: 'Photo job',
      code: 'photo-job',
      pricing: { method: 'flat', defaultChargeMinor: 5000 },
      requirements: { vehicle: true, photos: true },
      reviewRequired: true
    });
    expectStatus(photoType, 201);
    const photoJob = await owner.post('/api/v1/services').send({
      serviceTypeId: photoType.body.data.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    expectStatus(photoJob, 201);
    const photoSubmitted = await owner.post(`/api/v1/services/${photoJob.body.data.id}/submit`).send({ version: 0 });
    const photoAssigned = await owner.post(`/api/v1/services/${photoJob.body.data.id}/assign`).set('Idempotency-Key', 'assign-photo').send({
      driverId: photoDriver.body.data.id,
      version: photoSubmitted.body.data.version
    });
    expectStatus(photoAssigned, 200);
    expectStatus(await photoWorker.post(`/api/v1/driver/assignments/${photoAssigned.body.data.id}/respond`).send({ decision: 'accepted' }), 200);
    let photoVersion = (await owner.get(`/api/v1/services/${photoJob.body.data.id}`)).body.data.version as number;
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      const moved = await photoWorker.post(`/api/v1/driver/services/${photoJob.body.data.id}/advance`).send({ to, version: photoVersion });
      expectStatus(moved, 200);
      photoVersion = moved.body.data.version;
    }
    const missingPhoto = await photoWorker.post(`/api/v1/driver/services/${photoJob.body.data.id}/complete`).set('Idempotency-Key', 'complete-photo-missing').send({ version: photoVersion, payments: [] });
    expect(missingPhoto.status).toBe(400);
    const uploaded = await photoWorker.post('/api/v1/files').send({
      mime: 'image/png',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      category: 'service'
    });
    expectStatus(uploaded, 201);
    const completedPhoto = await photoWorker.post(`/api/v1/driver/services/${photoJob.body.data.id}/complete`).set('Idempotency-Key', 'complete-photo').send({
      version: photoVersion,
      payments: [],
      photoAttachmentIds: [uploaded.body.data.id]
    });
    expectStatus(completedPhoto, 200);
  });
});
