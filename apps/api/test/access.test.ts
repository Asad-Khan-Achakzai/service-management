import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { accessRouteRegistry } from '../src/modules/access/access.routes';
import { opsRouteRegistry } from '../src/modules/ops/ops.routes';
import { notificationRouteRegistry } from '../src/modules/notifications/notifications.routes';
import { announcementRouteRegistry } from '../src/modules/notifications/announcements.routes';
import { drainOutbox } from '../src/core/outbox/relay';
import { assertGrant, type CeilingActor, type CeilingRole } from '../src/modules/access/grant-ceiling';
import { AppError } from '../src/core/errors';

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
  const role = (name: string) => {
    const found = roles.body.data.find((item: { name: string }) => item.name === name);
    expect(found, name).toBeTruthy();
    return found as { id: string; name: string; permissionKeys: string[]; rank: number };
  };
  return { platform, owner, role };
}

async function acceptInvite(
  owner: {
    post: (path: string) => {
      send: (body: { name: string; email: string; roleId: string }) => PromiseLike<{ status: number; body: { data?: { devToken?: string } } }>;
    };
  },
  roleId: string,
  email: string,
  name: string
) {
  const invite = await owner.post('/api/v1/invitations').send({ name, email, roleId });
  expectStatus(invite, 201);
  const token = invite.body.data?.devToken;
  if (!token) throw new Error('invitation did not return a development token');
  expect(token).toEqual(expect.any(String));
  const accepted = await request(app).post('/api/v1/auth/invitations/accept').send({
    token,
    name,
    password: PASSWORD
  });
  expectStatus(accepted, 200);
}

describe('grant ceiling (pure)', () => {
  const manager: CeilingActor = {
    userId: 'manager',
    roleId: 'role-manager',
    permissions: new Set(['users.invite', 'users.manage', 'users.assign_role', 'drivers.create']),
    rank: 60,
    assignableRoleIds: ['role-driver'],
    isOwner: false
  };
  const driver: CeilingRole = { id: 'role-driver', permissionKeys: [], rank: 10, isOwnerRole: false };
  const ownerRole: CeilingRole = { id: 'role-owner', permissionKeys: ['owners.manage'], rank: 100, isOwnerRole: true };

  it('allows a lower assignable role and refuses every escalation shape', () => {
    expect(() => assertGrant(manager, driver, 'create-account')).not.toThrow();
    expect(() => assertGrant(manager, ownerRole, 'assign', 'someone')).toThrow(AppError);
    expect(() => assertGrant(manager, { ...driver, id: 'role-other' }, 'assign', 'someone')).toThrow(AppError);
    expect(() => assertGrant(manager, { ...driver, permissionKeys: ['finance.journal.post'] }, 'edit-role')).toThrow(AppError);
    expect(() => assertGrant(manager, { ...driver, permissionKeys: ['owners.manage'] }, 'edit-role')).toThrow(AppError);
    expect(() => assertGrant(manager, { ...driver, permissionKeys: ['platform.companies'] }, 'edit-role')).toThrow(AppError);
    expect(() => assertGrant(manager, driver, 'manage-account', 'manager')).toThrow(AppError);
    expect(() => assertGrant(manager, { id: 'role-manager', permissionKeys: [], rank: 60, isOwnerRole: false }, 'edit-role')).toThrow(AppError);
  });
});

describe('access and permissions (plan sections 8, 15, 22)', () => {
  it('logs in with a cookie, rejects a foreign origin, and hides reset tokens behind the same response', async () => {
    const { owner } = await bootstrap('origin');
    const evil = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ portal: 'company', companySlug: 'origin', identifier: 'owner@origin.test', password: PASSWORD });
    expectStatus(evil, 403);

    const me = await owner.get('/api/v1/auth/me');
    expectStatus(me, 200);
    expect(me.body.data.user.email).toBe('owner@origin.test');
    expect(me.body.data.permissions).toContain('owners.manage');
    expect(me.body.data.company.slug).toBe('origin');

    const unknown = await request(app).post('/api/v1/auth/login').send({
      email: 'nobody@origin.test',
      password: PASSWORD
    });
    const wrong = await request(app).post('/api/v1/auth/login').send({
      email: 'owner@origin.test',
      password: 'wrong-password'
    });
    expect(unknown.body.error.message).toBe(wrong.body.error.message);

    const forgot = await request(app).post('/api/v1/auth/password/forgot').send({
      email: 'owner@origin.test'
    });
    expectStatus(forgot, 200);
    expect(forgot.body.data.devToken).toBeTruthy();
  });

  it('keeps company A from reading company B and invalidates sessions on suspension', async () => {
    const a = await bootstrap('alpha');
    const b = await bootstrap('beta');
    const usersA = await a.owner.get('/api/v1/users');
    const usersB = await b.owner.get('/api/v1/users');
    expect(usersA.body.data.map((user: { email: string }) => user.email)).toEqual(['owner@alpha.test']);
    expect(usersB.body.data.map((user: { email: string }) => user.email)).toEqual(['owner@beta.test']);

    const ownerB = usersB.body.data[0].id as string;
    const crossed = await a.owner.get(`/api/v1/users/${ownerB}`);
    expectStatus(crossed, 404);
    const crossedWrite = await a.owner.post(`/api/v1/users/${ownerB}/status`).send({ status: 'suspended' });
    expectStatus(crossedWrite, 404);

    const suspended = await a.platform.post('/api/v1/platform/companies/' + (await a.owner.get('/api/v1/auth/me')).body.data.company.id + '/status').send({
      status: 'suspended'
    });
    expectStatus(suspended, 200);
    const after = await a.owner.get('/api/v1/auth/me');
    expectStatus(after, 401);
    expect(after.body.error.code).toBe('COMPANY_SUSPENDED');

    const companyId = suspended.body.data.id as string;
    expectStatus(await a.platform.post(`/api/v1/platform/companies/${companyId}/status`).send({ status: 'active' }), 200);
    const stale = await a.owner.get('/api/v1/auth/me');
    expectStatus(stale, 401);
    const fresh = await login('owner@alpha.test', 'alpha');
    expectStatus(await fresh.get('/api/v1/auth/me'), 200);
  });

  it('refuses a delegated manager every way of growing their own permissions', async () => {
    const { owner } = await bootstrap('deleg');
    const managerRole = (await owner.get('/api/v1/roles')).body.data.find((role: { name: string }) => role.name === 'Manager');
    const driverRole = (await owner.get('/api/v1/roles')).body.data.find((role: { name: string }) => role.name === 'Driver');
    const ownerRole = (await owner.get('/api/v1/roles')).body.data.find((role: { name: string }) => role.name === 'Company Admin');

    expectStatus(
      await owner.patch(`/api/v1/roles/${managerRole.id}`).send({
        permissionKeys: [...managerRole.permissionKeys, 'managers.create', 'roles.manage']
      }),
      200
    );
    expectStatus(await owner.patch('/api/v1/company/settings').send({ managerCreation: 'not_allowed' }), 200);
    const karachi = await owner.patch('/api/v1/company/settings').send({ timezone: 'Asia/Karachi' });
    expectStatus(karachi, 200);
    expect(karachi.body.data.timezone).toBe('Asia/Karachi');
    expectStatus(await owner.patch('/api/v1/company/settings').send({ timezone: 'Quetta' }), 400);
    await acceptInvite(owner, managerRole.id, 'mia@deleg.test', 'Mia Manager');
    const mia = await login('mia@deleg.test', 'deleg');
    const before = [...(await mia.get('/api/v1/auth/me')).body.data.permissions].sort();

    const blocked = await mia.post('/api/v1/invitations').send({
      name: 'Other',
      email: 'other@deleg.test',
      roleId: managerRole.id
    });
    expect(blocked.body.error.code).toBe('BUSINESS_RULE');

    expectStatus(await owner.patch('/api/v1/company/settings').send({ managerCreation: 'allowed' }), 200);
    const createdManager = await mia.post('/api/v1/invitations').send({
      name: 'Ned',
      email: 'ned@deleg.test',
      roleId: managerRole.id
    });
    expectStatus(createdManager, 201);
    const createdDriver = await mia.post('/api/v1/invitations').send({
      name: 'Dee',
      email: 'dee@deleg.test',
      roleId: driverRole.id
    });
    expectStatus(createdDriver, 201);

    const self = (await mia.get('/api/v1/auth/me')).body.data.user.id as string;
    expect((await mia.post(`/api/v1/users/${self}/role`).send({ roleId: ownerRole.id })).body.error.code).toBe('SELF_MODIFICATION');
    expect((await mia.post(`/api/v1/users/${self}/status`).send({ status: 'suspended' })).body.error.code).toBe('SELF_MODIFICATION');
    expect((await mia.patch(`/api/v1/roles/${managerRole.id}`).send({ permissionKeys: [...before, 'finance.journal.post'] })).body.error.code).toBe(
      'SELF_MODIFICATION'
    );
    expect(
      (await mia.patch(`/api/v1/roles/${driverRole.id}`).send({ permissionKeys: ['finance.journal.post'] })).body.error.code
    ).toBe('GRANT_CEILING_EXCEEDED');
    expect((await mia.patch(`/api/v1/roles/${driverRole.id}`).send({ permissionKeys: ['owners.manage'] })).body.error.code).toBe(
      'OWNER_ONLY_PERMISSION'
    );
    expect(
      (await mia.post('/api/v1/roles').send({ name: 'Platform Leak', permissionKeys: ['platform.companies'], rank: 20 })).body.error.code
    ).toBe('PLATFORM_PERMISSION_IN_COMPANY_ROLE');
    expect((await mia.post('/api/v1/invitations').send({ name: 'Own', email: 'own@deleg.test', roleId: ownerRole.id })).body.error.code).toBe(
      'ROLE_NOT_ASSIGNABLE'
    );
    expect((await mia.post('/api/v1/owners').send({ name: 'X', email: 'x@deleg.test', password: PASSWORD })).status).toBe(403);
    expect((await mia.patch(`/api/v1/roles/${driverRole.id}/delegation`).send({ rank: 10, assignableRoleIds: [] })).status).toBe(403);

    const ownerId = (await owner.get('/api/v1/auth/me')).body.data.user.id as string;
    expect((await mia.post(`/api/v1/users/${ownerId}/status`).send({ status: 'suspended' })).status).toBe(403);

    const after = [...(await mia.get('/api/v1/auth/me')).body.data.permissions].sort();
    expect(after).toEqual(before);

    await drainOutbox();
    const notices = await owner.get('/api/v1/notifications');
    expectStatus(notices, 200);
    expect(notices.body.data.some((item: { type: string }) => item.type === 'access.manager_created')).toBe(true);
  });

  it('keeps the last owner and lets an owner approve a manager account', async () => {
    const { owner } = await bootstrap('last');
    const me = await owner.get('/api/v1/auth/me');
    const ownerId = me.body.data.user.id as string;
    const removed = await owner.delete(`/api/v1/owners/${ownerId}`);
    expect(removed.body.error.code).toBe('LAST_OWNER');

    const managerRole = (await owner.get('/api/v1/roles')).body.data.find((role: { name: string }) => role.name === 'Manager');
    expectStatus(
      await owner.patch(`/api/v1/roles/${managerRole.id}`).send({
        permissionKeys: [...managerRole.permissionKeys, 'managers.create']
      }),
      200
    );
    expectStatus(await owner.patch('/api/v1/company/settings').send({ managerCreation: 'owner_approval' }), 200);
    await acceptInvite(owner, managerRole.id, 'mia@last.test', 'Mia');
    const mia = await login('mia@last.test', 'last');
    const pending = await mia.post('/api/v1/invitations').send({
      name: 'Ned',
      email: 'ned@last.test',
      roleId: managerRole.id
    });
    expectStatus(pending, 202);
    const approvalId = pending.body.data.approval.id as string;
    const key = 'approval-1';
    const first = await owner.post(`/api/v1/approvals/${approvalId}/decide`).set('Idempotency-Key', key).send({ decision: 'approved' });
    expectStatus(first, 200);
    const replay = await owner.post(`/api/v1/approvals/${approvalId}/decide`).set('Idempotency-Key', key).send({ decision: 'approved' });
    expectStatus(replay, 200);
    expect(replay.body.data).toEqual(first.body.data);
    const again = await owner.post(`/api/v1/approvals/${approvalId}/decide`).set('Idempotency-Key', 'approval-2').send({ decision: 'rejected' });
    expect(again.body.error.code).toBe('ALREADY_DECIDED');

    const users = await owner.get('/api/v1/users');
    expect(users.body.data.filter((user: { email: string }) => user.email === 'ned@last.test')).toHaveLength(1);
  });

  it('refuses every protected route without the declared permission', async () => {
    const { owner } = await bootstrap('routes');
    const driverRole = (await owner.get('/api/v1/roles')).body.data.find((role: { name: string }) => role.name === 'Driver');
    await acceptInvite(owner, driverRole.id, 'dee@routes.test', 'Dee');
    const dee = await login('dee@routes.test', 'routes');

    const anon = await request(app).get('/api/v1/users');
    expectStatus(anon, 401);

    for (const route of [...accessRouteRegistry, ...opsRouteRegistry, ...notificationRouteRegistry, ...announcementRouteRegistry]) {
      if (route.permission === 'public' || route.permission === 'authenticated') continue;
      const path = route.path.replaceAll(':id', '000000000000000000000001').replaceAll(':userId', '000000000000000000000001');
      const method = route.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete';
      const res = await dee[method](path).send({ decision: 'approved', status: 'suspended', reason: 'because', modules: {} });
      expect(res.status, `${route.method} ${route.path}`).toBe(403);
    }
  });

  it('rotates refresh tokens and revokes the family when an old token is reused', async () => {
    await bootstrap('tokens');
    const first = await request(app).post('/api/v1/auth/token').send({
      portal: 'company',
      companySlug: 'tokens',
      identifier: 'owner@tokens.test',
      password: PASSWORD,
      deviceId: 'phone-1'
    });
    expectStatus(first, 200);
    const rotated = await request(app).post('/api/v1/auth/token/refresh').send({
      refreshToken: first.body.data.refreshToken,
      deviceId: 'phone-1'
    });
    expectStatus(rotated, 200);
    expect(rotated.body.data.refreshToken).not.toBe(first.body.data.refreshToken);
    const reused = await request(app).post('/api/v1/auth/token/refresh').send({
      refreshToken: first.body.data.refreshToken,
      deviceId: 'phone-1'
    });
    expectStatus(reused, 401);
    const afterReuse = await request(app).post('/api/v1/auth/token/refresh').send({
      refreshToken: rotated.body.data.refreshToken,
      deviceId: 'phone-1'
    });
    expectStatus(afterReuse, 401);
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${rotated.body.data.accessToken}`);
    expectStatus(me, 401);
  });
});
