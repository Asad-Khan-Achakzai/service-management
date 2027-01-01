import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Role } from '../src/modules/access/models';
import { runAsSystem } from '../src/core/db/tenant-context';
import { migrateDocumentPermissions, runDocumentMigrations } from '../src/modules/ops/documents-migrate';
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
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  return { platform, owner: await login(`owner@${slug}.test`), companyId: created.body.data.id as string };
}

async function inviteManager(owner: Awaited<ReturnType<typeof login>>, slug: string) {
  const roles = await owner.get('/api/v1/roles');
  const manager = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
  const invited = await owner.post('/api/v1/invitations').send({ name: 'Mia Manager', email: `mia@${slug}.test`, roleId: manager.id });
  expectStatus(invited, 201);
  expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'Mia Manager', password: PASSWORD }), 200);
  return login(`mia@${slug}.test`);
}

describe('media phase 2 company fleet and documents', () => {
  it('gives new owner and manager roles document keys and leaves driver and custom roles unchanged', async () => {
    const { owner, companyId } = await ownerOf('media-p2-roles');
    const roles = await owner.get('/api/v1/roles');
    const byName = (name: string) => roles.body.data.find((role: { name: string }) => role.name === name);
    expect(byName('Company Admin').permissionKeys).toEqual(expect.arrayContaining(['documents.view', 'documents.manage']));
    expect(byName('Manager').permissionKeys).toEqual(expect.arrayContaining(['documents.view', 'documents.manage']));
    expect(byName('Driver').permissionKeys).not.toEqual(expect.arrayContaining(['documents.view']));
    const custom = await owner.post('/api/v1/roles').send({ name: 'Custom ops', permissionKeys: ['employees.manage', 'fleet.manage'], rank: 20 });
    expectStatus(custom, 201);
    expect(custom.body.data.permissionKeys).not.toEqual(expect.arrayContaining(['documents.view']));

    await runAsSystem(companyId, 'test', async () => {
      const ownerRole = await Role.findOne({ isOwnerRole: true });
      const managerRole = await Role.findOne({ name: 'Manager', isSystemTemplate: true });
      ownerRole!.permissionKeys = ownerRole!.permissionKeys.filter(key => key !== 'documents.view' && key !== 'documents.manage');
      managerRole!.permissionKeys = managerRole!.permissionKeys.filter(key => key !== 'documents.view' && key !== 'documents.manage');
      await ownerRole!.save();
      await managerRole!.save();
    });
    const first = await migrateDocumentPermissions();
    expect(first.affected.length).toBeGreaterThan(0);
    await runDocumentMigrations();
    const second = await runDocumentMigrations();
    expect(second).toBeTruthy();
    const after = await owner.get('/api/v1/roles');
    const ownerAfter = after.body.data.find((role: { name: string }) => role.name === 'Company Admin');
    expect(ownerAfter.permissionKeys).toEqual(expect.arrayContaining(['documents.view', 'documents.manage', 'employees.manage']));
    const customAfter = after.body.data.find((role: { name: string }) => role.name === 'Custom ops');
    expect(customAfter.permissionKeys).not.toEqual(expect.arrayContaining(['documents.view']));
  });

  it('stores logo, vehicle photo, and documents under the separate access rules', async () => {
    const home = await ownerOf('media-p2-files');
    const other = await ownerOf('media-p2-foreign');
    const manager = await inviteManager(home.owner, 'media-p2-files');
    const driver = await home.owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Fleet Driver', email: 'fleet@media-p2-files.test', password: PASSWORD, phone: '+971500030001' });
    expectStatus(driver, 201);
    const vehicle = await home.owner.post('/api/v1/fleet/vehicles').send({ name: 'Van', registration: 'P2-VAN' });
    expectStatus(vehicle, 201);
    expectStatus(await home.owner.patch(`/api/v1/fleet/vehicles/${vehicle.body.data.id}`).send({ assignedDriverId: driver.body.data.id }), 200);

    const logo = await home.owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'logo' });
    expectStatus(logo, 201);
    expectStatus(await home.owner.post('/api/v1/company/logo').send({ attachmentId: logo.body.data.id }), 200);
    const driverAgent = await login('fleet@media-p2-files.test');
    expectStatus(await driverAgent.get(`/api/v1/files/${logo.body.data.id}`), 200);

    const photo = await home.owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'vehicle_photo' });
    expectStatus(photo, 201);
    expectStatus(await home.owner.post(`/api/v1/fleet/vehicles/${vehicle.body.data.id}/photo`).send({ attachmentId: photo.body.data.id }), 200);
    expectStatus(await driverAgent.get(`/api/v1/files/${photo.body.data.id}`), 200);
    expectStatus(await driverAgent.get('/api/v1/driver/vehicle'), 200);
    expect((await driverAgent.get('/api/v1/driver/vehicle')).body.data.photoAttachmentId).toBe(photo.body.data.id);

    const uploaded = await home.owner.post('/api/v1/files/upload')
      .field('clientUploadId', 'reg-1')
      .field('category', 'record_document')
      .attach('file', PDF, { filename: 'registration.pdf', contentType: 'application/pdf' });
    expectStatus(uploaded, 201);
    const document = await home.owner.post('/api/v1/documents').send({
      ownerType: 'vehicle',
      ownerId: vehicle.body.data.id,
      documentType: 'registration',
      number: 'REG-1',
      expiryDate: '2027-12-01',
      attachmentId: uploaded.body.data.id
    });
    expectStatus(document, 201);
    expectStatus(await manager.get(`/api/v1/documents?ownerType=vehicle&ownerId=${vehicle.body.data.id}`), 200);
    expectStatus(await manager.get(`/api/v1/files/${uploaded.body.data.id}`), 200);
    expectStatus(await driverAgent.get(`/api/v1/files/${uploaded.body.data.id}`), 404);
    expectStatus(await driverAgent.get('/api/v1/documents'), 403);

    const identity = await home.owner.post('/api/v1/files/upload')
      .field('clientUploadId', 'id-1')
      .field('category', 'record_document')
      .attach('file', PDF, { filename: 'licence.pdf', contentType: 'application/pdf' });
    expectStatus(identity, 201);
    expectStatus(await home.owner.post('/api/v1/documents').send({
      ownerType: 'employee',
      ownerId: driver.body.data.employeeId,
      documentType: 'licence',
      attachmentId: identity.body.data.id
    }), 201);
    expectStatus(await driverAgent.get(`/api/v1/files/${identity.body.data.id}`), 404);

    const custom = await home.owner.post('/api/v1/roles').send({ name: 'Fleet only', permissionKeys: ['fleet.manage', 'employees.manage'], rank: 20 });
    expectStatus(custom, 201);
    const invited = await home.owner.post('/api/v1/invitations').send({ name: 'Fleet Clerk', email: 'clerk@media-p2-files.test', roleId: custom.body.data.id });
    expectStatus(invited, 201);
    expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'Fleet Clerk', password: PASSWORD }), 200);
    const clerk = await login('clerk@media-p2-files.test');
    expectStatus(await clerk.get(`/api/v1/files/${uploaded.body.data.id}`), 404);
    expectStatus(await clerk.get(`/api/v1/files/${photo.body.data.id}`), 200);

    expectStatus(await other.owner.get(`/api/v1/files/${photo.body.data.id}`), 404);
    expectStatus(await other.owner.get(`/api/v1/files/${uploaded.body.data.id}`), 404);

    const companyId = home.companyId;
    const requested = await home.platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Review vehicle documents during a support investigation.' });
    expectStatus(requested, 201);
    expectStatus(await home.owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const grant = requested.body.data.id as string;
    expectStatus(await home.platform.get(`/api/v1/files/${uploaded.body.data.id}`).set('x-support-access', grant), 200);
    expectStatus(await home.platform.post('/api/v1/company/logo').set('x-support-access', grant).send({ attachmentId: logo.body.data.id }), 403);
  });
});
