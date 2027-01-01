import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { TEST_PNG_BASE64 } from './helpers';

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
  return { owner: await login(`owner@${slug}.test`) };
}

async function uploadImage(agent: Awaited<ReturnType<typeof login>>, category: string) {
  const uploaded = await agent.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category });
  expectStatus(uploaded, 201);
  return uploaded.body.data.id as string;
}

describe('media form create and edit association', () => {
  it('creates records without media and keeps existing photos when unrelated fields change', async () => {
    const { owner } = await ownerOf('media-form-keep');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'No Photo', phone: '+971500040001' });
    expectStatus(driver, 201);
    expect((await owner.get(`/api/v1/drivers/${driver.body.data.id}`)).body.data.photoAttachmentId).toBeNull();

    const photo = await uploadImage(owner, 'profile');
    expectStatus(await owner.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).send({ attachmentId: photo }), 200);
    expectStatus(await owner.patch(`/api/v1/drivers/${driver.body.data.id}`).send({ name: 'Renamed Driver', phone: '+971500040002' }), 200);
    const afterPatch = await owner.get(`/api/v1/drivers/${driver.body.data.id}`);
    expect(afterPatch.body.data.photoAttachmentId).toBe(photo);
    expect(afterPatch.body.data.name).toBe('Renamed Driver');

    const replacement = await uploadImage(owner, 'profile');
    expectStatus(await owner.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).send({ attachmentId: replacement }), 200);
    expect((await owner.get(`/api/v1/drivers/${driver.body.data.id}`)).body.data.photoAttachmentId).toBe(replacement);
    expectStatus(await owner.delete(`/api/v1/employees/${driver.body.data.employeeId}/photo`), 200);
    expect((await owner.get(`/api/v1/drivers/${driver.body.data.id}`)).body.data.photoAttachmentId).toBeNull();
  });

  it('associates vehicle and asset photos after create and preserves them on edit', async () => {
    const { owner } = await ownerOf('media-form-fleet');
    const vehicle = await owner.post('/api/v1/fleet/vehicles').send({ name: 'Van', registration: 'FORM-1' });
    expectStatus(vehicle, 201);
    expect((await owner.get(`/api/v1/fleet/vehicles/${vehicle.body.data.id}`)).body.data.photoAttachmentId).toBeNull();
    const vehiclePhoto = await uploadImage(owner, 'vehicle_photo');
    expectStatus(await owner.post(`/api/v1/fleet/vehicles/${vehicle.body.data.id}/photo`).send({ attachmentId: vehiclePhoto }), 200);
    expectStatus(await owner.patch(`/api/v1/fleet/vehicles/${vehicle.body.data.id}`).send({ name: 'Renamed Van' }), 200);
    expect((await owner.get(`/api/v1/fleet/vehicles/${vehicle.body.data.id}`)).body.data.photoAttachmentId).toBe(vehiclePhoto);

    const asset = await owner.post('/api/v1/assets').send({ categoryName: 'Tools', tag: 'FORM-A1', name: 'Jack' });
    expectStatus(asset, 201);
    const assetPhoto = await uploadImage(owner, 'asset_photo');
    expectStatus(await owner.post(`/api/v1/assets/${asset.body.data.id}/photo`).send({ attachmentId: assetPhoto }), 200);
    expectStatus(await owner.patch(`/api/v1/assets/${asset.body.data.id}`).send({ name: 'Hydraulic jack' }), 200);
    const listed = await owner.get('/api/v1/assets');
    expect(listed.body.data.find((row: { id: string }) => row.id === asset.body.data.id).photoAttachmentId).toBe(assetPhoto);
  });

  it('attaches documents after the owner record exists and keeps tenant isolation', async () => {
    const home = await ownerOf('media-form-docs');
    const other = await ownerOf('media-form-foreign');
    const driver = await home.owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Doc Driver', phone: '+971500040011' });
    expectStatus(driver, 201);
    const uploaded = await home.owner.post('/api/v1/files/upload')
      .field('clientUploadId', 'licence-1')
      .field('category', 'record_document')
      .attach('file', PDF, { filename: 'licence.pdf', contentType: 'application/pdf' });
    expectStatus(uploaded, 201);
    expectStatus(await home.owner.post('/api/v1/documents').send({
      ownerType: 'employee',
      ownerId: driver.body.data.employeeId,
      documentType: 'licence',
      number: 'L-1',
      attachmentId: uploaded.body.data.id
    }), 201);
    const listed = await home.owner.get(`/api/v1/documents?ownerType=employee&ownerId=${driver.body.data.employeeId}`);
    expectStatus(listed, 200);
    expect(listed.body.data).toHaveLength(1);
    expectStatus(await other.owner.get(`/api/v1/files/${uploaded.body.data.id}`), 404);
    expectStatus(await other.owner.get(`/api/v1/drivers/${driver.body.data.id}`), 404);
  });

  it('exposes linked employee photos on the user directory', async () => {
    const { owner } = await ownerOf('media-form-users');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Linked Driver',
      email: 'linked@media-form-users.test',
      password: PASSWORD,
      phone: '+971500040021'
    });
    expectStatus(driver, 201);
    const photo = await uploadImage(owner, 'profile');
    expectStatus(await owner.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).send({ attachmentId: photo }), 200);
    const users = await owner.get('/api/v1/users?limit=100');
    expectStatus(users, 200);
    const linked = users.body.data.find((row: { email: string }) => row.email === 'linked@media-form-users.test');
    expect(linked.employeeId).toBe(driver.body.data.employeeId);
    expect(linked.photoAttachmentId).toBe(photo);
    const detail = await owner.get(`/api/v1/users/${linked.id}`);
    expect(detail.body.data.photoAttachmentId).toBe(photo);
  });
});
