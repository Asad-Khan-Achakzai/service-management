import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Attachment } from '../src/core/files/attachment.model';
import { Employee } from '../src/modules/ops/models';
import { runAsSystem } from '../src/core/db/tenant-context';
import { TEST_PNG_BASE64 } from './helpers';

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
  return { platform, owner: await login(`owner@${slug}.test`) };
}

async function uploadProfile(agent: Awaited<ReturnType<typeof login>>) {
  const uploaded = await agent.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'profile' });
  expectStatus(uploaded, 201);
  return uploaded.body.data.id as string;
}

describe('media phase 1 profile photos', () => {
  it('rejects a JSON upload whose bytes are not an image', async () => {
    const { owner } = await ownerOf('media-p1-sniff');
    const fake = Buffer.from('not-an-image').toString('base64');
    expectStatus(await owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: fake, category: 'profile' }), 400);
  });

  it('lets an employee set their own photo and keeps the old photo when replacement fails', async () => {
    const { owner } = await ownerOf('media-p1-self');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Self Driver', email: 'self@media-p1-self.test', password: PASSWORD, phone: '+971500020001' });
    expectStatus(driver, 201);
    const agent = await login('self@media-p1-self.test');
    const first = await uploadProfile(agent);
    expectStatus(await agent.post('/api/v1/me/photo').send({ attachmentId: first }), 200);
    const listed = await owner.get('/api/v1/drivers');
    expect(listed.body.data.find((row: { employeeId: string }) => row.employeeId === driver.body.data.employeeId).photoAttachmentId).toBe(first);
    expectStatus(await agent.get(`/api/v1/files/${first}`), 200);

    const stolen = await uploadProfile(owner);
    expectStatus(await agent.post('/api/v1/me/photo').send({ attachmentId: stolen }), 400);
    const afterFail = await owner.get(`/api/v1/drivers/${driver.body.data.id}`);
    expect(afterFail.body.data.photoAttachmentId).toBe(first);
    expectStatus(await agent.get(`/api/v1/files/${first}`), 200);

    const second = await uploadProfile(agent);
    expectStatus(await agent.post('/api/v1/me/photo').send({ attachmentId: second }), 200);
    expectStatus(await agent.get(`/api/v1/files/${second}`), 200);
    expectStatus(await agent.delete('/api/v1/me/photo'), 200);
    const cleared = await owner.get(`/api/v1/drivers/${driver.body.data.id}`);
    expect(cleared.body.data.photoAttachmentId).toBeNull();
  });

  it('blocks a driver from setting another employee photo and lets a colleague read a visible photo', async () => {
    const { owner } = await ownerOf('media-p1-acl');
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Alpha', email: 'alpha@media-p1-acl.test', password: PASSWORD, phone: '+971500020011' });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Beta', email: 'beta@media-p1-acl.test', password: PASSWORD, phone: '+971500020012' });
    expectStatus(first, 201);
    expectStatus(second, 201);
    const alpha = await login('alpha@media-p1-acl.test');
    const beta = await login('beta@media-p1-acl.test');
    const photo = await uploadProfile(owner);
    expectStatus(await owner.post(`/api/v1/employees/${first.body.data.employeeId}/photo`).send({ attachmentId: photo }), 200);
    expectStatus(await beta.post(`/api/v1/employees/${first.body.data.employeeId}/photo`).send({ attachmentId: await uploadProfile(beta) }), 403);
    expectStatus(await beta.get(`/api/v1/files/${photo}`), 200);
    expectStatus(await alpha.get(`/api/v1/files/${photo}`), 200);
  });

  it('hides photos from another company, custom roles without employee visibility, and support writes', async () => {
    const home = await ownerOf('media-p1-home');
    const other = await ownerOf('media-p1-other');
    const driver = await home.owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Home Driver', email: 'home@media-p1-home.test', password: PASSWORD, phone: '+971500020021' });
    expectStatus(driver, 201);
    const photo = await uploadProfile(home.owner);
    expectStatus(await home.owner.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).send({ attachmentId: photo }), 200);
    expectStatus(await other.owner.get(`/api/v1/files/${photo}`), 404);

    const roles = await home.owner.get('/api/v1/roles');
    const created = await home.owner.post('/api/v1/roles').send({ name: 'Expenses only', permissionKeys: ['expenses.create'], rank: 20 });
    expectStatus(created, 201);
    const invited = await home.owner.post('/api/v1/invitations').send({ name: 'Clerk', email: 'clerk@media-p1-home.test', roleId: created.body.data.id });
    expectStatus(invited, 201);
    expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'Clerk', password: PASSWORD }), 200);
    const clerk = await login('clerk@media-p1-home.test');
    expectStatus(await clerk.get(`/api/v1/files/${photo}`), 404);
    expectStatus(await clerk.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).send({ attachmentId: await uploadProfile(clerk) }), 403);

    const companyId = (await home.owner.get('/api/v1/auth/me')).body.data.company.id as string;
    const requested = await home.platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Review employee photos for a support ticket.' });
    expectStatus(requested, 201);
    expectStatus(await home.owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const grant = requested.body.data.id as string;
    expectStatus(await home.platform.get(`/api/v1/files/${photo}`).set('x-support-access', grant), 200);
    expectStatus(await home.platform.post('/api/v1/files').set('x-support-access', grant).send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'profile' }), 403);
    expectStatus(await home.platform.post(`/api/v1/employees/${driver.body.data.employeeId}/photo`).set('x-support-access', grant).send({ attachmentId: photo }), 403);

    const unowned = await uploadProfile(home.owner);
    const driverAgent = await login('home@media-p1-home.test');
    expectStatus(await driverAgent.get(`/api/v1/files/${unowned}`), 404);
    expectStatus(await home.owner.delete(`/api/v1/files/${photo}`), 404);

    await runAsSystem(companyId, 'test', async () => {
      const employee = await Employee.findById(driver.body.data.employeeId);
      expect(String(employee?.photoAttachmentId)).toBe(photo);
      const claimed = await Attachment.findById(photo);
      expect(claimed?.ownerType).toBe('employee');
    });
    void roles;
  });
});
