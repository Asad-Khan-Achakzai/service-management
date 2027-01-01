import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Attachment } from '../src/core/files/attachment.model';
import { cleanupUnownedUploads } from '../src/core/files/file-cleanup';
import { runAsSystem } from '../src/core/db/tenant-context';
import { assignAlwaysOpenShift, TEST_PNG_BASE64, uploadSelfie } from './helpers';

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

describe('media phase 6 cleanup and storage usage', () => {
  it('removes expired unowned files and keeps claimed files and referenced selfies', async () => {
    const owner = await ownerOf('media-p6');
    const expired = await owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'profile' });
    expectStatus(expired, 201);
    const claimed = await owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'logo' });
    expectStatus(claimed, 201);
    expectStatus(await owner.post('/api/v1/company/logo').send({ attachmentId: claimed.body.data.id }), 200);

    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@media-p6.test', password: PASSWORD });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('sami@media-p6.test');
    const selfieId = await uploadSelfie(worker);
    expectStatus(await worker.post('/api/v1/driver/check-in').set('Idempotency-Key', 'p6-in').send({ selfieAttachmentId: selfieId }), 201);

    const usage = await owner.get('/api/v1/company/storage');
    expectStatus(usage, 200);
    expect(usage.body.data.fileCount).toBeGreaterThan(0);
    expect(usage.body.data.totalBytes).toBeGreaterThan(0);
    expectStatus(await worker.get('/api/v1/company/storage'), 403);

    const me = await owner.get('/api/v1/auth/me');
    await runAsSystem(me.body.data.company.id, 'test', async () => {
      const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      await Attachment.collection.updateOne({ _id: (await Attachment.findById(expired.body.data.id))!._id }, { $set: { createdAt: old } });
      await Attachment.collection.updateOne({ _id: (await Attachment.findById(claimed.body.data.id))!._id }, { $set: { createdAt: old } });
      await Attachment.collection.updateOne({ _id: (await Attachment.findById(selfieId))!._id }, { $set: { createdAt: old } });
      const removed = await cleanupUnownedUploads();
      expect(removed).toBeGreaterThanOrEqual(1);
      expect(await Attachment.findById(expired.body.data.id)).toBeNull();
      expect(await Attachment.findById(claimed.body.data.id)).toBeTruthy();
      expect(await Attachment.findById(selfieId)).toBeTruthy();
    });
    expectStatus(await owner.get(`/api/v1/files/${claimed.body.data.id}`), 200);
    expectStatus(await owner.get(`/api/v1/files/${selfieId}`), 200);
  });
});
