import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { resetRateLimits } from '../src/core/auth/http';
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

describe('dispatch create service contract', () => {
  it('stores title, agreed price, optional type, and service phone without changing the customer', async () => {
    const owner = await ownerOf('create-dispatch');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500000021' });
    expectStatus(customer, 201);

    const missing = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dispatch-missing').send({
      intent: 'queue',
      title: 'Tyre change',
      location: { address: 'Marina Walk' }
    });
    expect(missing.status).toBe(400);

    const created = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dispatch-queue').send({
      intent: 'queue',
      title: 'Tyre change',
      notes: 'Front left',
      customerId: customer.body.data.id,
      contactPhone: '+971500000099',
      agreedPriceMinor: 12500,
      location: { address: 'Marina Walk', lat: 25.08, lng: 55.14 }
    });
    expectStatus(created, 201);
    expect(created.body.data.assignmentResult).toBe('queued');
    expect(created.body.data.status).toBe('pending_assignment');

    const detail = await owner.get(`/api/v1/services/${created.body.data.serviceId}`);
    expectStatus(detail, 200);
    expect(detail.body.data.title).toBe('Tyre change');
    expect(detail.body.data.contactPhone.raw).toBe('+971500000099');
    expect(detail.body.data.pricing.netMinor).toBe(12500);
    expect(detail.body.data.pricing.taxMinor).toBe(0);
    expect(detail.body.data.pricing.source).toBe('agreed');
    expect(detail.body.data.type).toBeNull();
    expect(detail.body.data.location.coordinates).toEqual([55.14, 25.08]);

    const profile = await owner.get(`/api/v1/customers/${customer.body.data.id}`);
    expect(profile.body.data.phones[0].raw).toBe('+971500000021');

    const named = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dispatch-name-only').send({
      intent: 'queue',
      title: 'Walk-in',
      customerName: 'Walk In Name',
      contactPhone: '+971500000088',
      agreedPriceMinor: 1000,
      location: { lat: 25.1, lng: 55.1 }
    });
    expectStatus(named, 201);
    const namedDetail = await owner.get(`/api/v1/services/${named.body.data.serviceId}`);
    expectStatus(namedDetail, 200);
    expect(namedDetail.body.data.customer.name).toBe('Walk In Name');
    expect(namedDetail.body.data.contactPhone.raw).toBe('+971500000088');
    const listed = await owner.get('/api/v1/customers?q=Walk%20In%20Name');
    expectStatus(listed, 200);
    const listedRows = Array.isArray(listed.body.data) ? listed.body.data : listed.body.data.items;
    expect(listedRows.some((row: { name: string }) => row.name === 'Walk In Name')).toBe(false);
    const unchanged = await owner.get(`/api/v1/customers/${customer.body.data.id}`);
    expect(unchanged.body.data.name).toBe('Karim');
    expect(unchanged.body.data.phones[0].raw).toBe('+971500000021');

    const typed = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dispatch-typed').send({
      intent: 'draft',
      title: 'Typed draft',
      serviceTypeId: tyre.id,
      agreedPriceMinor: 8000,
      location: { lat: 25.08, lng: 55.14 }
    });
    expectStatus(typed, 201);
    const draft = await owner.get(`/api/v1/services/${typed.body.data.serviceId}`);
    expect(draft.body.data.status).toBe('draft');
    expect(draft.body.data.type.name).toBeTruthy();

    const search = await owner.get('/api/v1/services?q=Tyre%20change');
    expectStatus(search, 200);
    expect(search.body.data.some((row: { title: string }) => row.title === 'Tyre change')).toBe(true);

    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 41001' });
    expectStatus(vehicle, 201);
    const legacy = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Marina' }
    });
    expectStatus(legacy, 201);
    expect(legacy.body.data.pricing.netMinor).toBeGreaterThan(0);
  });

  it('ranks with real assignment load and rechecks equipment at assign time', async () => {
    const owner = await ownerOf('create-rank');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    const categoryId = seeded.body.data.categories[0].id;
    const tagged = await owner.post('/api/v1/catalogue/types').send({
      categoryId,
      name: 'Winch recovery',
      code: 'winch-recovery',
      pricing: { method: 'flat', defaultChargeMinor: 20000 },
      requirements: { equipmentTags: ['winch'] }
    });
    expectStatus(tagged, 201);

    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Amina Driver', email: 'amina@create-rank.test', password: PASSWORD, capabilityTags: ['winch'] });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Omar Driver', email: 'omar@create-rank.test', password: PASSWORD });
    expectStatus(first, 201);
    expectStatus(second, 201);
    await assignAlwaysOpenShift(owner, [first.body.data.employeeId, second.body.data.employeeId]);
    expectStatus(await checkInWithSelfie(await login('amina@create-rank.test')), 201);
    expectStatus(await checkInWithSelfie(await login('omar@create-rank.test')), 201);

    const preview = await owner.post('/api/v1/dispatch/recommendations/preview').send({
      location: { lat: 25.08, lng: 55.14 }
    });
    expectStatus(preview, 200);
    expect(preview.body.data.candidates.length).toBeGreaterThan(1);

    const queued = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'rank-first').set('Assignment-Idempotency-Key', 'rank-first-assign').send({
      intent: 'assign',
      title: 'First job',
      agreedPriceMinor: 9000,
      location: { lat: 25.08, lng: 55.14 },
      driverId: first.body.data.id
    });
    expectStatus(queued, 201);
    expect(queued.body.data.assignmentResult).toBe('offer_sent');

    const after = await owner.post('/api/v1/dispatch/recommendations/preview').send({
      location: { lat: 25.08, lng: 55.14 }
    });
    expectStatus(after, 200);
    const amina = after.body.data.candidates.find((row: { id: string }) => row.id === first.body.data.id);
    const omar = after.body.data.candidates.find((row: { id: string }) => row.id === second.body.data.id);
    expect(amina.assignedToday).toBe(1);
    expect(omar.assignedToday).toBe(0);
    expect(after.body.data.candidates.find((row: { eligible: boolean }) => row.eligible)?.id).toBe(second.body.data.id);

    const typed = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'rank-equip').send({
      intent: 'queue',
      title: 'Winch job',
      serviceTypeId: tagged.body.data.id,
      agreedPriceMinor: 20000,
      location: { lat: 25.08, lng: 55.14 }
    });
    expectStatus(typed, 201);
    const recs = await owner.get(`/api/v1/services/${typed.body.data.serviceId}/recommendations`);
    expectStatus(recs, 200);
    const blocked = recs.body.data.find((row: { id: string }) => row.id === second.body.data.id);
    expect(blocked.eligible).toBe(false);
    expect(blocked.excludedReason).toMatch(/winch/i);

    const submitted = await owner.get(`/api/v1/services/${typed.body.data.serviceId}`);
    const denied = await owner.post(`/api/v1/services/${typed.body.data.serviceId}/assign`).set('Idempotency-Key', 'assign-no-winch').send({
      driverId: second.body.data.id,
      version: submitted.body.data.version
    });
    expect(denied.status).toBeGreaterThanOrEqual(400);
  });

  it('persists destination coordinates through intake create and retrieval', async () => {
    const owner = await ownerOf('create-destination');
    const created = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dest-queue').send({
      intent: 'queue',
      title: 'Recovery',
      agreedPriceMinor: 15000,
      location: { address: 'Pickup pin', lat: 25.08, lng: 55.14 },
      destination: { address: 'Workshop pin', lat: 25.14, lng: 55.22 }
    });
    expectStatus(created, 201);
    const detail = await owner.get(`/api/v1/services/${created.body.data.serviceId}`);
    expectStatus(detail, 200);
    expect(detail.body.data.location.coordinates).toEqual([55.14, 25.08]);
    expect(detail.body.data.destination.coordinates).toEqual([55.22, 25.14]);
    expect(detail.body.data.destination.address).toBe('Workshop pin');

    const invalid = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'dest-invalid').send({
      intent: 'queue',
      title: 'Bad destination',
      agreedPriceMinor: 15000,
      location: { lat: 25.08, lng: 55.14 },
      destination: { lat: 120, lng: 55.22 }
    });
    expect(invalid.status).toBe(400);
  });

  it('resolves pasted Maps links only for authenticated creators', async () => {
    const owner = await ownerOf('create-maps-link');
    const parsed = await owner.post('/api/v1/maps/resolve-link').send({
      url: 'https://maps.google.com/?q=25.173058,55.402184'
    });
    expectStatus(parsed, 200);
    expect(parsed.body.data.lat).toBe(25.173058);
    expect(parsed.body.data.lng).toBe(55.402184);

    const invalid = await owner.post('/api/v1/maps/resolve-link').send({
      url: 'https://maps.google.com/?q=Marina'
    });
    expect(invalid.status).toBe(400);

    const anonymous = await request(app).post('/api/v1/maps/resolve-link').send({
      url: 'https://maps.google.com/?q=25.173058,55.402184'
    });
    expect(anonymous.status).toBe(401);

    resetRateLimits();
    for (let i = 0; i < 20; i += 1) {
      expectStatus(await owner.post('/api/v1/maps/resolve-link').send({
        url: 'https://maps.google.com/?q=25.173058,55.402184'
      }), 200);
    }
    const limited = await owner.post('/api/v1/maps/resolve-link').send({
      url: 'https://maps.google.com/?q=25.173058,55.402184'
    });
    expect(limited.status).toBe(429);
  });
});
