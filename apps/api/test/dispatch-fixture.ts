import request from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Company, User } from '../src/modules/access/models';
import { drainOutbox } from '../src/core/outbox/relay';
import { assignAlwaysOpenShift, checkInWithSelfie } from './helpers';

export const app = createApp();
export const PASSWORD = 'correct-horse-1';
let sequence = 0;
export const unique = (prefix: string): string => `${prefix}-${Date.now()}-${(sequence += 1)}`;

export function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

export async function login(email: string) {
  const agent = request.agent(app);
  expectStatus(await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD }), 200);
  return agent;
}
export type Agent = Awaited<ReturnType<typeof login>>;

export async function newCompany(slug: string) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  const company = await Company.findOne({ slug });
  const ownerUser = await User.findOne({ email: `owner@${slug}.test` });
  return { slug, platform, companyId: company!._id, owner: await login(`owner@${slug}.test`), ownerId: String(ownerUser!._id) };
}
export type TestCompany = Awaited<ReturnType<typeof newCompany>>;

export async function newDriver(company: TestCompany, name: string) {
  const email = `${name.toLowerCase()}@${company.slug}.test`;
  const created = await company.owner
    .post('/api/v1/drivers')
    .set('Idempotency-Key', unique('driver'))
    .send({ name: `${name} Driver`, email, password: PASSWORD, phone: `+97150${String(1_000_000 + (sequence += 1))}` });
  expectStatus(created, 201);
  await assignAlwaysOpenShift(company.owner, [created.body.data.employeeId]);
  await drainOutbox();
  const agent = await login(email);
  expectStatus(await checkInWithSelfie(agent, { lat: 25.2, lng: 55.27 }), 201);
  const user = await User.findOne({ email });
  return { id: created.body.data.id as string, employeeId: created.body.data.employeeId as string, userId: String(user!._id), email, agent };
}
export type TestDriver = Awaited<ReturnType<typeof newDriver>>;

/** A service waiting for assignment, with a customer whose contact details must stay private. */
export async function newService(company: TestCompany) {
  const seeded = await company.owner.post('/api/v1/catalogue/seed').send({});
  const type = seeded.body.data.types.find((row: { code: string }) => row.code === 'flat-tyre');
  const customer = await company.owner.post('/api/v1/customers').send({ name: 'Karim Customer', phone: `+97155${String(1_000_000 + (sequence += 1))}` });
  expectStatus(customer, 201);
  const vehicle = await company.owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: unique('D'), make: 'Toyota' });
  expectStatus(vehicle, 201);
  const created = await company.owner.post('/api/v1/services').send({
    serviceTypeId: type.id,
    customerId: customer.body.data.id,
    customerVehicleId: vehicle.body.data.id,
    location: { address: 'Sheikh Zayed Road', lat: 25.2, lng: 55.27 }
  });
  expectStatus(created, 201);
  const submitted = await company.owner.post(`/api/v1/services/${created.body.data.id}/submit`).send({ version: 0 });
  expectStatus(submitted, 200);
  return { id: created.body.data.id as string, version: submitted.body.data.version as number };
}

export async function assign(company: TestCompany, service: { id: string; version: number }, driver: TestDriver) {
  const res = await company.owner
    .post(`/api/v1/services/${service.id}/assign`)
    .set('Idempotency-Key', unique('assign'))
    .send({ driverId: driver.id, version: service.version });
  expectStatus(res, 200);
  return res.body.data.id as string;
}

export const respond = (driver: TestDriver, assignmentId: string, body: Record<string, unknown>) =>
  driver.agent.post(`/api/v1/driver/assignments/${assignmentId}/respond`).send(body);

export const reassign = (company: TestCompany, serviceId: string, body: Record<string, unknown>) =>
  company.owner.post(`/api/v1/services/${serviceId}/reassign`).set('Idempotency-Key', unique('reassign')).send(body);

export const serviceNow = async (company: TestCompany, id: string) => (await company.owner.get(`/api/v1/services/${id}`)).body.data;

export const inbox = async (agent: Agent) => (await agent.get('/api/v1/notifications')).body.data as Array<Record<string, any>>;
