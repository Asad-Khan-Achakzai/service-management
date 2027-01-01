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
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  return { platform, owner: await login(`owner@${slug}.test`), companyId: created.body.data.id as string };
}

async function inviteRole(owner: Awaited<ReturnType<typeof login>>, slug: string, email: string, permissionKeys: string[]) {
  const role = await owner.post('/api/v1/roles').send({ name: `Role ${email}`, permissionKeys, rank: 20 });
  expectStatus(role, 201);
  const invited = await owner.post('/api/v1/invitations').send({ name: email, email, roleId: role.body.data.id });
  expectStatus(invited, 201);
  expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: email, password: PASSWORD }), 200);
  return login(email);
}

describe('media phase 4 expense receipts', () => {
  it('stores optional receipts and hides them from create-only users who did not submit the expense', async () => {
    const { owner, platform, companyId } = await ownerOf('media-p4');
    const submitter = await inviteRole(owner, 'media-p4', 'submit@media-p4.test', ['expenses.create']);
    const other = await inviteRole(owner, 'media-p4', 'other@media-p4.test', ['expenses.create']);
    const managerRoles = await owner.get('/api/v1/roles');
    const managerRole = managerRoles.body.data.find((role: { name: string }) => role.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({ name: 'Mia Manager', email: 'mia@media-p4.test', roleId: managerRole.id });
    expectStatus(invited, 201);
    expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'Mia Manager', password: PASSWORD }), 200);
    const manager = await login('mia@media-p4.test');

    const category = await submitter.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    expectStatus(category, 201);
    const bare = await submitter.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 1200, description: 'No receipt' });
    expectStatus(bare, 201);

    const photo = await submitter.post('/api/v1/files').send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'expense' });
    expectStatus(photo, 201);
    const pdf = await submitter.post('/api/v1/files/upload')
      .field('clientUploadId', 'receipt-pdf')
      .field('category', 'expense')
      .attach('file', PDF, { filename: 'receipt.pdf', contentType: 'application/pdf' });
    expectStatus(pdf, 201);
    const created = await submitter.post('/api/v1/expenses').send({
      categoryId: category.body.data.id,
      amountMinor: 3400,
      description: 'Fuel with receipts',
      receiptAttachmentIds: [photo.body.data.id, pdf.body.data.id]
    });
    expectStatus(created, 201);

    expectStatus(await submitter.get(`/api/v1/files/${photo.body.data.id}`), 200);
    expectStatus(await submitter.get(`/api/v1/files/${pdf.body.data.id}`), 200);
    expectStatus(await manager.get(`/api/v1/files/${photo.body.data.id}`), 200);
    expectStatus(await other.get(`/api/v1/files/${photo.body.data.id}`), 404);
    expectStatus(await other.get(`/api/v1/expenses/${created.body.data.id}`), 404);

    const otherList = await other.get('/api/v1/expenses');
    expectStatus(otherList, 200);
    expect(otherList.body.data.find((row: { id: string }) => row.id === created.body.data.id)).toBeUndefined();
    const submitterList = await submitter.get('/api/v1/expenses');
    expect(submitterList.body.data.find((row: { id: string }) => row.id === created.body.data.id).receipts).toHaveLength(2);
    const managerList = await manager.get('/api/v1/expenses');
    expect(managerList.body.data.find((row: { id: string }) => row.id === created.body.data.id)).toBeTruthy();

    const fake = await submitter.post('/api/v1/files').send({ mime: 'image/png', dataBase64: Buffer.from('not-an-image').toString('base64'), category: 'expense' });
    expect(fake.status).toBe(400);

    const requested = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Review expense receipts during a support investigation.' });
    expectStatus(requested, 201);
    expectStatus(await owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    expectStatus(await platform.get(`/api/v1/files/${photo.body.data.id}`).set('x-support-access', requested.body.data.id), 200);
    expectStatus(await platform.post('/api/v1/files').set('x-support-access', requested.body.data.id).send({ mime: 'image/png', dataBase64: TEST_PNG_BASE64, category: 'expense' }), 403);
  });
});
