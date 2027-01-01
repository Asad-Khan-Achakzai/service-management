import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD });
  expectStatus(res, 200);
  return agent;
}

async function bootstrap(slug: string) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  return login(`owner@${slug}.test`);
}

async function tokenLogin(email: string, slug: string, deviceId: string) {
  const res = await request(app).post('/api/v1/auth/token').send({
    portal: 'company',
    companySlug: slug,
    identifier: email,
    password: PASSWORD,
    deviceId
  });
  expectStatus(res, 200);
  return res.body.data as { accessToken: string; refreshToken: string };
}

describe('session revocation and workspace', () => {
  it('rejects refresh after logout, password reset, and device revoke', async () => {
    const owner = await bootstrap('sess');
    const first = await tokenLogin('owner@sess.test', 'sess', 'phone-a');
    expectStatus(await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${first.accessToken}`), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: first.refreshToken, deviceId: 'phone-a' }), 401);
    expectStatus(await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${first.accessToken}`), 401);

    const second = await tokenLogin('owner@sess.test', 'sess', 'phone-b');
    const forgot = await request(app).post('/api/v1/auth/password/forgot').send({ email: 'owner@sess.test' });
    expectStatus(forgot, 200);
    expectStatus(await request(app).post('/api/v1/auth/password/reset').send({ token: forgot.body.data.devToken, password: 'correct-horse-2' }), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: second.refreshToken, deviceId: 'phone-b' }), 401);

    const third = await request(app).post('/api/v1/auth/token').send({
      portal: 'company',
      companySlug: 'sess',
      identifier: 'owner@sess.test',
      password: 'correct-horse-2',
      deviceId: 'phone-c'
    });
    expectStatus(third, 200);
    const devices = await request(app).get('/api/v1/auth/devices').set('Authorization', `Bearer ${third.body.data.accessToken}`);
    expectStatus(devices, 200);
    expect(devices.body.data.some((row: { deviceId: string }) => row.deviceId === 'phone-c')).toBe(true);
    expectStatus(await request(app).post('/api/v1/auth/devices/phone-c/revoke').set('Authorization', `Bearer ${third.body.data.accessToken}`), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: third.body.data.refreshToken, deviceId: 'phone-c' }), 401);
    expectStatus(await owner.get('/api/v1/auth/me'), 401);
  });

  it('returns workspace surfaces for owner, driver, and a linked dual user', async () => {
    const owner = await bootstrap('work');
    const ownerWs = await owner.get('/api/v1/auth/workspace');
    expectStatus(ownerWs, 200);
    expect(ownerWs.body.data.surfaces).toContain('operations');
    expect(ownerWs.body.data.landing).toBe('operations');

    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@work.test', password: PASSWORD });
    expectStatus(driver, 201);
    const driverLogin = await tokenLogin('sami@work.test', 'work', 'driver-phone');
    const driverWs = await request(app).get('/api/v1/auth/workspace').set('Authorization', `Bearer ${driverLogin.accessToken}`);
    expectStatus(driverWs, 200);
    expect(driverWs.body.data.surfaces).toEqual(['driver']);
    expect(driverWs.body.data.hasDriverProfile).toBe(true);
    expect(driverWs.body.data.permissions).toEqual([]);

    const roles = await owner.get('/api/v1/roles');
    const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({ name: 'Dana Manager', email: 'dana@work.test', roleId: managerRole.id });
    expectStatus(invited, 201);
    expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invited.body.data.devToken, name: 'Dana Manager', password: PASSWORD }), 200);
    const users = await owner.get('/api/v1/users');
    const manager = users.body.data.find((user: { email: string }) => user.email === 'dana@work.test');
    expectStatus(await owner.post(`/api/v1/drivers/${driver.body.data.id}/unlink-user`).send({}), 200);
    expectStatus(await owner.post(`/api/v1/drivers/${driver.body.data.id}/link-user`).send({ userId: manager.id }), 200);
    const dual = await tokenLogin('dana@work.test', 'work', 'dual-phone');
    const dualWs = await request(app).get('/api/v1/auth/workspace').set('Authorization', `Bearer ${dual.accessToken}`);
    expectStatus(dualWs, 200);
    expect(dualWs.body.data.surfaces).toEqual(['operations', 'driver']);
    expect(dualWs.body.data.landing).toBe('operations');
    expect(dualWs.body.data.permissions).toContain('dispatch.assign');
  });

  it('rejects refresh after password change, email change, and deactivation', async () => {
    const owner = await bootstrap('cred');
    const first = await tokenLogin('owner@cred.test', 'cred', 'phone-change');
    expectStatus(await request(app).post('/api/v1/auth/password/change').set('Authorization', `Bearer ${first.accessToken}`).send({ current: PASSWORD, next: 'correct-horse-9' }), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: first.refreshToken, deviceId: 'phone-change' }), 200);
    expectStatus(await owner.get('/api/v1/auth/me'), 401);

    const other = await request(app).post('/api/v1/auth/token').send({
      portal: 'company',
      companySlug: 'cred',
      identifier: 'owner@cred.test',
      password: 'correct-horse-9',
      deviceId: 'phone-other'
    });
    expectStatus(other, 200);
    const cookie = request.agent(app);
    expectStatus(await cookie.post('/api/v1/auth/login').send({ email: 'owner@cred.test', password: 'correct-horse-9' }), 200);
    const change = await cookie.post('/api/v1/auth/email-change').send({ email: 'owner2@cred.test', currentPassword: 'correct-horse-9' });
    expectStatus(change, 200);
    expectStatus(await request(app).post('/api/v1/auth/email-change/confirm').send({ token: change.body.data.devToken }), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: other.body.data.refreshToken, deviceId: 'phone-other' }), 401);

    const ownerAfter = request.agent(app);
    expectStatus(await ownerAfter.post('/api/v1/auth/login').send({ email: 'owner2@cred.test', password: 'correct-horse-9' }), 200);
    const driver = await ownerAfter.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Sami Driver', email: 'sami@cred.test', password: PASSWORD });
    expectStatus(driver, 201);
    const driverTokens = await tokenLogin('sami@cred.test', 'cred', 'driver-cred');
    const users = await ownerAfter.get('/api/v1/users');
    const driverUser = users.body.data.find((user: { email: string }) => user.email === 'sami@cred.test');
    expectStatus(await ownerAfter.post(`/api/v1/users/${driverUser.id}/status`).send({ status: 'deactivated' }), 200);
    expectStatus(await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: driverTokens.refreshToken, deviceId: 'driver-cred' }), 401);
  });
});
