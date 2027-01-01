import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { SupportAccess } from '../src/modules/access/models';
import { AuditLog } from '../src/core/audit/audit.model';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string, _companySlug?: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({
    email: identifier,
    password: PASSWORD
  });
  expectStatus(res, 200);
  return agent;
}

async function bootstrap(slug: string) {
  const email = `platform-${slug}@example.com`;
  await createPlatformUser({ name: 'Platform', email, password: PASSWORD });
  const platform = await login(email);
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  const owner = await login(`owner@${slug}.test`, slug);
  const roles = await owner.get('/api/v1/roles');
  expectStatus(roles, 200);
  const role = (name: string) => roles.body.data.find((item: { name: string }) => item.name === name) as { id: string };
  return { platform, owner, role, companyId: created.body.data.id as string };
}

describe('support access', () => {
  it('creates, lists, and lets the owner approve a two-hour read-only grant', async () => {
    const { platform, owner, companyId } = await bootstrap('support-a');
    const created = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({
      reason: 'Testing customer service issue and investigating a driver assignment problem.'
    });
    expectStatus(created, 201);
    expect(created.body.data.status).toBe('pending');
    expect(created.body.data.companyName).toBe('support-a');

    const listed = await platform.get('/api/v1/platform/support-access');
    expectStatus(listed, 200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].status).toBe('pending');

    const inbox = await owner.get('/api/v1/support-access');
    expectStatus(inbox, 200);
    expect(inbox.body.data[0].requesterName).toBe('Platform');
    expect(inbox.body.data[0].reason).toContain('driver assignment');

    const approved = await owner.post(`/api/v1/support-access/${created.body.data.id}/decide`).send({ decision: 'approved' });
    expectStatus(approved, 200);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.grantActive).toBe(true);
    const expires = new Date(approved.body.data.expiresAt).getTime();
    expect(expires - Date.now()).toBeGreaterThan(90 * 60 * 1000);
    expect(expires - Date.now()).toBeLessThanOrEqual(2 * 60 * 60 * 1000 + 5000);

    const audits = await AuditLog.find({ action: { $in: ['support.request', 'support.decide'] } });
    expect(audits.map(row => row.action).sort()).toEqual(['support.decide', 'support.request']);
  });

  it('lets the platform operator inspect company records and rejects writes', async () => {
    const { platform, owner, companyId } = await bootstrap('support-b');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Support Customer', phone: '+971500000111' });
    expectStatus(customer, 201);
    await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'SUP-1', make: 'Toyota' });
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Support Driver',
      email: 'driver@support-b.test',
      password: PASSWORD,
      phone: '+971500000112'
    });
    expectStatus(driver, 201);

    const requested = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Inspect records' });
    expectStatus(requested, 201);
    expectStatus(await owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);

    const grant = requested.body.data.id as string;
    const customers = await platform.get('/api/v1/customers').set('x-support-access', grant);
    expectStatus(customers, 200);
    expect(customers.body.data.some((row: { name: string }) => row.name === 'Support Customer')).toBe(true);

    const detail = await platform.get(`/api/v1/customers/${customer.body.data.id}`).set('x-support-access', grant);
    expectStatus(detail, 200);
    expect(detail.body.data.vehicles[0].plate).toBe('SUP-1');

    expectStatus(await platform.get('/api/v1/services').set('x-support-access', grant), 200);
    expectStatus(await platform.get('/api/v1/drivers').set('x-support-access', grant), 200);
    expectStatus(await platform.get('/api/v1/ledger/trial-balance').set('x-support-access', grant), 200);

    expectStatus(await platform.post('/api/v1/customers').set('x-support-access', grant).send({ name: 'Nope' }), 403);
    expectStatus(
      await platform.patch(`/api/v1/customers/${customer.body.data.id}`).set('x-support-access', grant).send({ name: 'Changed' }),
      403
    );
    expectStatus(await platform.post('/api/v1/driver/check-in').set('x-support-access', grant).send({}), 403);
    expectStatus(
      await platform.post('/api/v1/ledger/journals').set('x-support-access', grant).send({
        date: '2026-12-19',
        description: 'blocked',
        lines: []
      }),
      403
    );

    const unchanged = await owner.get(`/api/v1/customers/${customer.body.data.id}`);
    expect(unchanged.body.data.name).toBe('Support Customer');
  });

  it('grants no access after decline, expiry, or revocation', async () => {
    const { platform, owner, companyId } = await bootstrap('support-c');
    await owner.post('/api/v1/customers').send({ name: 'Hidden', phone: '+971500000113' });

    const declinedReq = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Please decline' });
    expectStatus(await owner.post(`/api/v1/support-access/${declinedReq.body.data.id}/decide`).send({ decision: 'declined' }), 200);
    const declinedList = await platform.get('/api/v1/platform/support-access');
    expect(declinedList.body.data[0].status).toBe('declined');
    expectStatus(await platform.get('/api/v1/customers').set('x-support-access', declinedReq.body.data.id), 403);

    const expiredReq = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Please expire' });
    expectStatus(await owner.post(`/api/v1/support-access/${expiredReq.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    await SupportAccess.updateOne({ _id: expiredReq.body.data.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredList = await platform.get('/api/v1/platform/support-access');
    expect(expiredList.body.data.find((row: { id: string }) => row.id === expiredReq.body.data.id).status).toBe('expired');
    expectStatus(await platform.get('/api/v1/customers').set('x-support-access', expiredReq.body.data.id), 403);

    const revokedReq = await platform.post(`/api/v1/platform/companies/${companyId}/support-access`).send({ reason: 'Please revoke' });
    expectStatus(await owner.post(`/api/v1/support-access/${revokedReq.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    expectStatus(await platform.get('/api/v1/customers').set('x-support-access', revokedReq.body.data.id), 200);
    expectStatus(await owner.post(`/api/v1/support-access/${revokedReq.body.data.id}/revoke`).send({}), 200);
    expectStatus(await platform.get('/api/v1/customers').set('x-support-access', revokedReq.body.data.id), 403);
    const revokeAudit = await AuditLog.findOne({ action: 'support.revoke' });
    expect(revokeAudit).toBeTruthy();
  });

  it('blocks managers, drivers, and cross-tenant grants', async () => {
    const a = await bootstrap('support-d');
    const b = await bootstrap('support-e');
    const managerRole = a.role('Manager');
    const driverRole = a.role('Driver');
    const invited = await a.owner.post('/api/v1/invitations').send({
      name: 'Maya Manager',
      email: 'maya@support-d.test',
      roleId: managerRole.id
    });
    expectStatus(invited, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: invited.body.data.devToken,
        name: 'Maya Manager',
        password: PASSWORD
      }),
      200
    );
    expectStatus(
      await a.owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
        name: 'Dan Driver',
        email: 'dan@support-d.test',
        password: PASSWORD
      }),
      201
    );

    const requested = await a.platform.post(`/api/v1/platform/companies/${a.companyId}/support-access`).send({ reason: 'Need access' });
    const manager = await login('maya@support-d.test', 'support-d');
    const driver = await login('dan@support-d.test', 'support-d');
    expectStatus(await manager.get('/api/v1/support-access'), 403);
    expectStatus(await manager.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    expectStatus(await driver.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    expectStatus(await manager.get('/api/v1/platform/jobs'), 403);
    expectStatus(await driver.get('/api/v1/platform/jobs'), 403);

    expectStatus(await a.owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const foreign = await b.owner.post('/api/v1/customers').send({ name: 'Other Tenant', phone: '+971500000114' });
    expectStatus(foreign, 201);
    const stolen = await a.platform.get(`/api/v1/customers/${foreign.body.data.id}`).set('x-support-access', requested.body.data.id);
    expect(stolen.status).toBe(404);

    expectStatus(await a.platform.get('/api/v1/customers'), 403);
    expectStatus(await b.owner.get('/api/v1/platform/support-access'), 403);
    void driverRole;
  });
});
