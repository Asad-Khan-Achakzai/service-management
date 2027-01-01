import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { assignAlwaysOpenShift, checkInWithSelfie, TEST_PNG_BASE64 } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';
const PDF = Buffer.from('%PDF-1.1\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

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

describe('media phase 5 workforce evidence', () => {
  it('honors requireSelfie and keeps leave files on the employee and attendance.decide rule', async () => {
    const owner = await ownerOf('media-p5');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@media-p5.test', password: PASSWORD });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('sami@media-p5.test');

    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'p5-missing').send({}), 400);
    expectStatus(await owner.patch('/api/v1/company/policies').send({ requireSelfie: false }), 200);
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'p5-optional').send({}), 201);
    expectStatus(await worker.post('/api/v1/driver/check-out').set('Idempotency-Key', 'p5-out').send({}), 200);

    expectStatus(await owner.patch('/api/v1/company/policies').send({ requireSelfie: true }), 200);
    const other = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Other Driver', email: 'other@media-p5.test', password: PASSWORD });
    expectStatus(other, 201);
    await assignAlwaysOpenShift(owner, [other.body.data.employeeId]);
    const otherWorker = await login('other@media-p5.test');
    expectStatus(await otherWorker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'p5-other-missing').send({}), 400);
    expectStatus(await checkInWithSelfie(otherWorker), 201);

    const uploaded = await worker.post('/api/v1/files/upload')
      .field('clientUploadId', 'leave-pdf')
      .field('category', 'workforce')
      .attach('file', PDF, { filename: 'leave.pdf', contentType: 'application/pdf' });
    expectStatus(uploaded, 201);
    const leave = await worker.post('/api/v1/leave').send({
      type: 'sick',
      from: '2026-12-29',
      to: '2026-12-29',
      reason: 'Clinic',
      attachmentIds: [uploaded.body.data.id]
    });
    expectStatus(leave, 201);
    expectStatus(await worker.get(`/api/v1/files/${uploaded.body.data.id}`), 200);
    expectStatus(await owner.get(`/api/v1/files/${uploaded.body.data.id}`), 200);
    expectStatus(await otherWorker.get(`/api/v1/files/${uploaded.body.data.id}`), 404);

    const photo = await worker.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'selfie' });
    expectStatus(photo, 201);
    expectStatus(await otherWorker.get(`/api/v1/files/${photo.body.data.id}`), 404);
  });
});
