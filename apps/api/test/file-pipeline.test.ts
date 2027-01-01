import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { Attachment } from '../src/core/files/attachment.model';
import { cleanupOrphanStorageObjects } from '../src/core/files/file-cleanup';
import { saveUpload } from '../src/core/files/file-service';
import { storage, uploadRoot } from '../src/core/files/storage';
import { runAsSystem } from '../src/core/db/tenant-context';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { TEST_PNG_BASE64 } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';
const PNG = Buffer.from(TEST_PNG_BASE64, 'base64');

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

describe('file pipeline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps authenticated reads, range responses, and rejects unauthenticated or foreign access', async () => {
    const owner = await ownerOf('file-pipe-read');
    const uploaded = await owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'profile' });
    expectStatus(uploaded, 201);
    const id = uploaded.body.data.id as string;

    const full = await owner.get(`/api/v1/files/${id}`);
    expect(full.status).toBe(200);
    expect(Buffer.from(full.body).equals(PNG)).toBe(true);

    const ranged = await owner.get(`/api/v1/files/${id}`).set('Range', 'bytes=0-3');
    expect(ranged.status).toBe(206);
    expect(ranged.headers['content-range']).toBe(`bytes 0-3/${PNG.length}`);
    expect(ranged.headers['content-length']).toBe('4');

    const invalid = await owner.get(`/api/v1/files/${id}`).set('Range', 'bytes=9999-10000');
    expect(invalid.status).toBe(416);
    expect(invalid.headers['content-range']).toBe(`bytes */${PNG.length}`);

    expect((await request(app).get(`/api/v1/files/${id}`)).status).toBe(401);

    const other = await ownerOf('file-pipe-other');
    expect((await other.get(`/api/v1/files/${id}`)).status).toBe(404);
  });

  it('deletes the stored object when metadata insert fails', async () => {
    const owner = await ownerOf('file-pipe-rollback');
    const me = await owner.get('/api/v1/auth/me');
    const companyId = me.body.data.company.id as string;
    vi.spyOn(Attachment, 'create').mockRejectedValueOnce(new Error('insert failed'));

    await expect(
      runAsSystem(companyId, 'test', () =>
        saveUpload({ data: PNG, mime: 'image/png', category: 'profile', uploadedBy: me.body.data.user.id })
      )
    ).rejects.toThrow('insert failed');

    const leftover = await runAsSystem(companyId, 'test', async () => Attachment.find({}).lean());
    expect(leftover).toHaveLength(0);
    const listed = await storage.list(`${companyId}/`);
    expect(listed).toHaveLength(0);
  });

  it('waits 24 hours before deleting an orphan and skips deletion when verification fails', async () => {
    const companyId = new Types.ObjectId();
    const staleKey = `${companyId}/general/stale`;
    const freshKey = `${companyId}/general/fresh`;
    await storage.put(staleKey, PNG);
    await storage.put(freshKey, PNG);
    const stalePath = join(uploadRoot(), staleKey);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(stalePath, old, old);

    await runAsSystem(companyId, 'test', async () => {
      expect(await cleanupOrphanStorageObjects()).toBe(1);
    });
    await expect(storage.stat(staleKey)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await storage.stat(freshKey)).size).toBe(PNG.length);

    await storage.put(staleKey, PNG);
    await utimes(stalePath, old, old);
    vi.spyOn(Attachment, 'findOne').mockImplementationOnce(() => {
      throw new Error('db unavailable');
    });
    await runAsSystem(companyId, 'test', async () => {
      expect(await cleanupOrphanStorageObjects()).toBe(0);
    });
    expect((await storage.stat(staleKey)).size).toBe(PNG.length);
  });
});
