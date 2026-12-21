import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Role, User } from '../src/modules/access/models';
import { AuditLog } from '../src/core/audit/audit.model';
import { applyIdentityMigration, scanIdentity } from '../src/modules/access/email-migration';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(email: string, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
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
    owner: { name: 'Olivia Admin', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  const owner = await login(`owner@${slug}.test`);
  const roles = await owner.get('/api/v1/roles');
  expectStatus(roles, 200);
  const role = (name: string) => roles.body.data.find((item: { name: string }) => item.name === name) as {
    id: string;
    permissionKeys: string[];
  };
  return { platform, owner, role, companyId: created.body.data.id as string };
}

describe('unified authentication and global email identity', () => {
  it('logs Super Admin, Company Admin, Manager, and Driver in with email only', async () => {
    const { owner, role, platform } = await bootstrap('types');
    expect((await platform.get('/api/v1/auth/me')).body.data.user.realm).toBe('platform');
    expect((await owner.get('/api/v1/auth/me')).body.data.user.email).toBe('owner@types.test');

    const managerRole = role('Manager');
    const driverRole = role('Driver');
    const managerInvite = await owner.post('/api/v1/invitations').send({
      name: 'Mia',
      email: 'mia@types.test',
      roleId: managerRole.id
    });
    expectStatus(managerInvite, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: managerInvite.body.data.devToken,
        name: 'Mia',
        password: PASSWORD
      }),
      200
    );
    const driverInvite = await owner.post('/api/v1/invitations').send({
      name: 'Dee',
      email: 'dee@types.test',
      roleId: driverRole.id
    });
    expectStatus(driverInvite, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: driverInvite.body.data.devToken,
        name: 'Dee',
        password: PASSWORD
      }),
      200
    );

    const manager = await login('mia@types.test');
    const driver = await login('dee@types.test');
    expect((await manager.get('/api/v1/auth/me')).body.data.company.slug).toBe('types');
    expect((await driver.get('/api/v1/auth/me')).body.data.permissions).toEqual([]);
    expect(role('Company Admin').permissionKeys).toContain('finance.reports.view');
    expect(managerRole.permissionKeys).toContain('dispatch.assign');
    expect(role('Accountant')).toBeUndefined();
    expect(role('Dispatcher')).toBeUndefined();
  });

  it('accepts the legacy login body and ignores a foreign slug', async () => {
    await bootstrap('legacy');
    const same = await request(app).post('/api/v1/auth/login').send({
      portal: 'company',
      companySlug: 'legacy',
      identifier: '  Owner@Legacy.TEST ',
      password: PASSWORD
    });
    expectStatus(same, 200);
    expect(same.body.data.user.email).toBe('owner@legacy.test');

    const foreign = await request(app).post('/api/v1/auth/login').send({
      portal: 'company',
      companySlug: 'someone-else',
      identifier: 'owner@legacy.test',
      password: PASSWORD
    });
    expectStatus(foreign, 200);
    expect(foreign.body.data.company.slug).toBe('legacy');
  });

  it('rejects unknown, wrong, inactive, and suspended-company logins with a generic failure', async () => {
    const { platform, owner, companyId } = await bootstrap('deny');
    const unknown = await request(app).post('/api/v1/auth/login').send({ email: 'nobody@deny.test', password: PASSWORD });
    const wrong = await request(app).post('/api/v1/auth/login').send({ email: 'owner@deny.test', password: 'wrong-password-1' });
    expectStatus(unknown, 401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);

    const managerRole = (await owner.get('/api/v1/roles')).body.data.find((item: { name: string }) => item.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({ name: 'Pat', email: 'pat@deny.test', roleId: managerRole.id });
    expectStatus(invited, 201);
    const invitedLogin = await request(app).post('/api/v1/auth/login').send({ email: 'pat@deny.test', password: PASSWORD });
    expectStatus(invitedLogin, 401);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: invited.body.data.devToken,
        name: 'Pat',
        password: PASSWORD
      }),
      200
    );
    const users = await owner.get('/api/v1/users');
    const managerId = users.body.data.find((user: { email: string }) => user.email === 'pat@deny.test').id as string;
    expectStatus(await owner.post(`/api/v1/users/${managerId}/status`).send({ status: 'suspended' }), 200);
    const suspendedUser = await request(app).post('/api/v1/auth/login').send({ email: 'pat@deny.test', password: PASSWORD });
    expectStatus(suspendedUser, 401);

    await platform.post(`/api/v1/platform/companies/${companyId}/status`).send({ status: 'suspended' });
    const suspendedCompany = await request(app).post('/api/v1/auth/login').send({ email: 'owner@deny.test', password: PASSWORD });
    expectStatus(suspendedCompany, 401);
    expect(suspendedCompany.body.error.code).toBe('COMPANY_SUSPENDED');
  });

  it('rejects a duplicate email across companies and realms, including concurrent creates', async () => {
    const first = await bootstrap('dup-a');
    const secondPlatform = first.platform;
    const clash = await secondPlatform.post('/api/v1/platform/companies').send({
      legalName: 'Dup B LLC',
      tradingName: 'dup-b',
      slug: 'dup-b',
      owner: { name: 'Other', email: 'OWNER@DUP-A.TEST', password: PASSWORD }
    });
    expectStatus(clash, 409);

    const platformClash = await secondPlatform.post('/api/v1/platform/users').send({
      name: 'Copy',
      email: 'owner@dup-a.test',
      password: PASSWORD
    });
    expectStatus(platformClash, 409);

    const [one, two] = await Promise.all([
      secondPlatform.post('/api/v1/platform/companies').send({
        legalName: 'Race One LLC',
        tradingName: 'race-one',
        slug: 'race-one',
        owner: { name: 'One', email: 'race@shared.test', password: PASSWORD }
      }),
      secondPlatform.post('/api/v1/platform/companies').send({
        legalName: 'Race Two LLC',
        tradingName: 'race-two',
        slug: 'race-two',
        owner: { name: 'Two', email: 'race@shared.test', password: PASSWORD }
      })
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('allows a phone-only account and fails phone login unless exactly one active user matches', async () => {
    const a = await bootstrap('phone-a');
    const driverRole = a.role('Driver');
    const invited = await a.owner.post('/api/v1/invitations').send({
      name: 'Phone Only',
      phone: '+971500000001',
      roleId: driverRole.id
    });
    expectStatus(invited, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: invited.body.data.devToken,
        name: 'Phone Only',
        password: PASSWORD
      }),
      200
    );
    const phoneLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: '+971500000001',
      password: PASSWORD
    });
    expectStatus(phoneLogin, 200);

    const missing = await request(app).post('/api/v1/auth/login').send({ identifier: '+971500000099', password: PASSWORD });
    expectStatus(missing, 401);

    const b = await bootstrap('phone-b');
    const second = await b.owner.post('/api/v1/invitations').send({
      name: 'Phone Twin',
      phone: '+971500000001',
      roleId: b.role('Driver').id
    });
    expectStatus(second, 201);
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({
        token: second.body.data.devToken,
        name: 'Phone Twin',
        password: PASSWORD
      }),
      200
    );
    const ambiguous = await request(app).post('/api/v1/auth/login').send({
      identifier: '+971500000001',
      password: PASSWORD
    });
    expectStatus(ambiguous, 401);

    const stored = await User.findOne({ phoneNormalized: '+971500000001', email: null });
    expect(stored).toBeTruthy();
  });

  it('does not replace an email until the new address is verified', async () => {
    const { owner } = await bootstrap('mail');
    const me = await owner.get('/api/v1/auth/me');
    const userId = me.body.data.user.id as string;

    const patched = await owner.patch(`/api/v1/users/${userId}`).send({ email: 'new@mail.test' });
    expectStatus(patched, 400);

    const requested = await owner.post('/api/v1/auth/email-change').send({
      email: 'New@Mail.TEST',
      currentPassword: PASSWORD
    });
    expectStatus(requested, 200);
    expect((await owner.get('/api/v1/auth/me')).body.data.user.email).toBe('owner@mail.test');
    expect((await User.findById(userId))!.email).toBe('owner@mail.test');
    expect((await User.findById(userId))!.pendingEmail).toBe('new@mail.test');

    const bad = await request(app).post('/api/v1/auth/email-change/confirm').send({ token: 'x'.repeat(24) });
    expectStatus(bad, 401);

    const token = requested.body.data.devToken as string;
    expectStatus(await request(app).post('/api/v1/auth/email-change/confirm').send({ token }), 200);
    expectStatus(await request(app).post('/api/v1/auth/email-change/confirm').send({ token }), 401);
    expectStatus(await owner.get('/api/v1/auth/me'), 401);

    const reloginOld = await request(app).post('/api/v1/auth/login').send({ email: 'owner@mail.test', password: PASSWORD });
    expectStatus(reloginOld, 401);
    const reloginNew = await login('new@mail.test');
    expect((await reloginNew.get('/api/v1/auth/me')).body.data.user.email).toBe('new@mail.test');

    const audits = await AuditLog.find({ action: 'user.email_changed' });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]?.after)).not.toContain(token);

    const again = await reloginNew.post('/api/v1/auth/email-change').send({
      email: 'later@mail.test',
      currentPassword: PASSWORD
    });
    expectStatus(again, 200);
    await User.updateOne({ _id: userId }, { $set: { 'emailChange.expiresAt': new Date(Date.now() - 1000) } });
    expectStatus(await request(app).post('/api/v1/auth/email-change/confirm').send({ token: again.body.data.devToken }), 401);
  });

  it('keeps invitation and password-reset tokens single-use and does not reveal missing emails', async () => {
    const { owner, role } = await bootstrap('tokens-id');
    const invited = await owner.post('/api/v1/invitations').send({
      name: 'Inv',
      email: 'inv@tokens-id.test',
      roleId: role('Driver').id
    });
    expectStatus(invited, 201);
    const inviteToken = invited.body.data.devToken as string;
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({ token: inviteToken, name: 'Inv', password: PASSWORD }),
      200
    );
    expectStatus(
      await request(app).post('/api/v1/auth/invitations/accept').send({ token: inviteToken, name: 'Inv', password: PASSWORD }),
      401
    );

    const clash = await owner.post('/api/v1/invitations').send({
      name: 'Copy',
      email: 'inv@tokens-id.test',
      roleId: role('Driver').id
    });
    expectStatus(clash, 409);

    const missing = await request(app).post('/api/v1/auth/password/forgot').send({ email: 'missing@tokens-id.test' });
    const present = await request(app).post('/api/v1/auth/password/forgot').send({ email: 'owner@tokens-id.test' });
    expectStatus(missing, 200);
    expectStatus(present, 200);
    expect(missing.body.data.devToken).toBeUndefined();
    const resetToken = present.body.data.devToken as string;
    expectStatus(await request(app).post('/api/v1/auth/password/reset').send({ token: resetToken, password: 'another-horse-1' }), 200);
    expectStatus(await request(app).post('/api/v1/auth/password/reset').send({ token: resetToken, password: 'another-horse-1' }), 401);
  });

  it('rate-limits repeated login failures for the same email', async () => {
    await bootstrap('limit');
    let last = 0;
    for (let i = 0; i < 21; i += 1) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: 'owner@limit.test', password: 'wrong-password-1' });
      last = res.status;
    }
    expect(last).toBe(429);
  });

  it('refuses retired roles and backfills a missing emailNormalized value', async () => {
    const { owner, companyId } = await bootstrap('retire');
    await Role.collection.insertOne({
      companyId: (await Role.collection.findOne({ name: 'Driver' }))!.companyId,
      name: 'Accountant',
      permissionKeys: ['finance.reports.view'],
      rank: 50,
      assignableRoleIds: [],
      isOwnerRole: false,
      isSystemTemplate: true,
      isRetired: true
    });
    const retired = await Role.collection.findOne({ name: 'Accountant' });
    const assign = await owner.post('/api/v1/invitations').send({
      name: 'Acc',
      email: 'acc@retire.test',
      roleId: String(retired!._id)
    });
    expect(assign.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');

    await User.updateMany({ email: 'owner@retire.test' }, { $unset: { emailNormalized: 1 } });
    const scan = await scanIdentity();
    expect(scan.duplicates).toEqual([]);
    await applyIdentityMigration();
    const restored = await User.findOne({ email: 'owner@retire.test' });
    expect(restored?.emailNormalized).toBe('owner@retire.test');
  });
});
