import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { assignAlwaysOpenShift, checkInWithSelfie, TEST_PNG_BASE64 } from './helpers';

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

async function uploadServicePhoto(agent: Awaited<ReturnType<typeof login>>) {
  const uploaded = await agent.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'service' });
  expectStatus(uploaded, 201);
  return uploaded.body.data.id as string;
}

async function readyJob(owner: Awaited<ReturnType<typeof login>>, slug: string, photos: boolean) {
  const seeded = await owner.post('/api/v1/catalogue/seed').send({});
  const type = photos
    ? await owner.post('/api/v1/catalogue/types').send({
        categoryId: seeded.body.data.categories[0].id,
        name: `Photo ${slug}`,
        code: `photo-${slug}`,
        pricing: { method: 'flat', defaultChargeMinor: 5000 },
        requirements: { vehicle: true, photos: true },
        reviewRequired: false
      })
    : { status: 200, body: { data: seeded.body.data.types.find((row: { code: string }) => row.code === 'flat-tyre') } };
  if (photos) expectStatus(type, 201);
  const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: `+9715${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}` });
  const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: `P3 ${slug.slice(-4)}` });
  const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: `sami@${slug}.test`, password: PASSWORD });
  expectStatus(driver, 201);
  await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
  const worker = await login(`sami@${slug}.test`);
  expectStatus(await checkInWithSelfie(worker), 201);
  const created = await owner.post('/api/v1/services').send({
    serviceTypeId: photos ? type.body.data.id : type.body.data.id,
    customerId: customer.body.data.id,
    customerVehicleId: vehicle.body.data.id,
    location: { address: 'Marina' }
  });
  expectStatus(created, 201);
  const submitted = await owner.post(`/api/v1/services/${created.body.data.id}/submit`).send({ version: 0 });
  const assigned = await owner.post(`/api/v1/services/${created.body.data.id}/assign`).set('Idempotency-Key', `assign-${slug}`).send({
    driverId: driver.body.data.id,
    version: submitted.body.data.version
  });
  expectStatus(assigned, 200);
  expectStatus(await worker.post(`/api/v1/driver/assignments/${assigned.body.data.id}/respond`).send({ decision: 'accepted' }), 200);
  let version = (await owner.get(`/api/v1/services/${created.body.data.id}`)).body.data.version as number;
  for (const to of ['en_route', 'arrived', 'in_progress']) {
    const moved = await worker.post(`/api/v1/driver/services/${created.body.data.id}/advance`).send({ to, version });
    expectStatus(moved, 200);
    version = moved.body.data.version;
  }
  return { worker, driverId: driver.body.data.id as string, serviceId: created.body.data.id as string, version, customerId: customer.body.data.id as string, vehicleId: vehicle.body.data.id as string, typeId: photos ? type.body.data.id as string : type.body.data.id as string };
}

describe('media phase 3 completion photos', () => {
  it('rejects missing, extra, duplicate, foreign, and reused completion photos and allows later reads', async () => {
    const owner = await ownerOf('media-p3');
    const job = await readyJob(owner, 'media-p3', true);
    const missing = await job.worker.post(`/api/v1/driver/services/${job.serviceId}/complete`).set('Idempotency-Key', 'p3-missing').send({ version: job.version, payments: [] });
    expect(missing.status).toBe(400);

    const photos = [];
    for (let index = 0; index < 7; index += 1) photos.push(await uploadServicePhoto(job.worker));
    const seventh = await job.worker.post(`/api/v1/driver/services/${job.serviceId}/complete`).set('Idempotency-Key', 'p3-seven').send({
      version: job.version,
      payments: [],
      photoAttachmentIds: photos
    });
    expect(seventh.status).toBe(400);

    const duplicate = await job.worker.post(`/api/v1/driver/services/${job.serviceId}/complete`).set('Idempotency-Key', 'p3-dup').send({
      version: job.version,
      payments: [],
      photoAttachmentIds: [photos[0], photos[0]]
    });
    expect(duplicate.status).toBe(400);

    const otherDriver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Other Driver', email: 'other@media-p3.test', password: PASSWORD });
    expectStatus(otherDriver, 201);
    await assignAlwaysOpenShift(owner, [otherDriver.body.data.employeeId]);
    const otherWorker = await login('other@media-p3.test');
    expectStatus(await checkInWithSelfie(otherWorker), 201);
    const foreign = await uploadServicePhoto(otherWorker);
    const stolen = await job.worker.post(`/api/v1/driver/services/${job.serviceId}/complete`).set('Idempotency-Key', 'p3-stolen').send({
      version: job.version,
      payments: [],
      photoAttachmentIds: [foreign]
    });
    expect(stolen.status).toBe(400);

    const completed = await job.worker.post(`/api/v1/driver/services/${job.serviceId}/complete`).set('Idempotency-Key', 'p3-ok').send({
      version: job.version,
      payments: [],
      photoAttachmentIds: [photos[0], photos[1]]
    });
    expectStatus(completed, 200);

    const detail = await owner.get(`/api/v1/services/${job.serviceId}`);
    expectStatus(detail, 200);
    expect(detail.body.data.completionAttachments.map((row: { id: string }) => row.id)).toEqual([photos[0], photos[1]]);
    expectStatus(await owner.get(`/api/v1/files/${photos[0]}`), 200);
    expectStatus(await job.worker.get(`/api/v1/files/${photos[0]}`), 200);
    expectStatus(await otherWorker.get(`/api/v1/files/${photos[0]}`), 404);

    const second = await owner.post('/api/v1/services').send({
      serviceTypeId: job.typeId,
      customerId: job.customerId,
      customerVehicleId: job.vehicleId,
      location: { address: 'Marina' }
    });
    expectStatus(second, 201);
    const submitted = await owner.post(`/api/v1/services/${second.body.data.id}/submit`).send({ version: 0 });
    const assigned = await owner.post(`/api/v1/services/${second.body.data.id}/assign`).set('Idempotency-Key', 'assign-p3-second').send({
      driverId: job.driverId,
      version: submitted.body.data.version
    });
    expectStatus(assigned, 200);
    expectStatus(await job.worker.post(`/api/v1/driver/assignments/${assigned.body.data.id}/respond`).send({ decision: 'accepted' }), 200);
    let version = (await owner.get(`/api/v1/services/${second.body.data.id}`)).body.data.version as number;
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      const moved = await job.worker.post(`/api/v1/driver/services/${second.body.data.id}/advance`).send({ to, version });
      expectStatus(moved, 200);
      version = moved.body.data.version;
    }
    const reused = await job.worker.post(`/api/v1/driver/services/${second.body.data.id}/complete`).set('Idempotency-Key', 'p3-reuse').send({
      version,
      payments: [],
      photoAttachmentIds: [photos[0]]
    });
    expect(reused.status).toBe(400);
    const own = await uploadServicePhoto(job.worker);
    expectStatus(await job.worker.post(`/api/v1/driver/services/${second.body.data.id}/complete`).set('Idempotency-Key', 'p3-second-ok').send({
      version,
      payments: [],
      photoAttachmentIds: [own]
    }), 200);
  });
});
