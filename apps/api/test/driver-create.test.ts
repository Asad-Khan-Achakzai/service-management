import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { User } from '../src/modules/access/models';
import { DriverProfile } from '../src/modules/ops/models';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

function driverKey(label: string) {
  return `drv-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function login(email: string) {
  const agent = request.agent(app);
  expectStatus(await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD }), 200);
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

async function counts(owner: Awaited<ReturnType<typeof login>>) {
  const drivers = await owner.get('/api/v1/drivers');
  const employees = await owner.get('/api/v1/employees');
  const users = await owner.get('/api/v1/users?limit=100');
  expectStatus(drivers, 200);
  expectStatus(employees, 200);
  expectStatus(users, 200);
  return {
    drivers: drivers.body.data.length,
    employees: employees.body.data.length,
    users: users.body.data.length
  };
}

describe('driver creation integrity', () => {
  it('creates employee, profile, and login together and allows a missing phone', async () => {
    const owner = await ownerOf('drv-create-ok');
    const created = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('ok')).send({
      name: 'No Phone',
      email: 'nophone@drv-create-ok.test',
      password: PASSWORD
    });
    expectStatus(created, 201);
    const detail = await owner.get(`/api/v1/drivers/${created.body.data.id}`);
    expectStatus(detail, 200);
    expect(detail.body.data.employeeId).toBe(created.body.data.employeeId);
    expect(detail.body.data.email).toBe('nophone@drv-create-ok.test');
    const users = await owner.get('/api/v1/users?limit=100');
    const loginUser = users.body.data.find((row: { email: string }) => row.email === 'nophone@drv-create-ok.test');
    expect(loginUser.employeeId).toBe(created.body.data.employeeId);
  });

  it('rejects a duplicate phone or email without leaving an orphan employee', async () => {
    const owner = await ownerOf('drv-create-dup');
    expectStatus(
      await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('first')).send({
        name: 'First',
        email: 'first@drv-create-dup.test',
        password: PASSWORD,
        phone: '+971500099001'
      }),
      201
    );
    const before = await counts(owner);

    const phoneDup = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('phone')).send({
      name: 'Phone Dup',
      email: 'phone-dup@drv-create-dup.test',
      password: PASSWORD,
      phone: '+971500099001'
    });
    expectStatus(phoneDup, 409);
    expect(phoneDup.body.error.message).toMatch(/phone/i);

    const emailDup = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('email')).send({
      name: 'Email Dup',
      email: 'first@drv-create-dup.test',
      password: PASSWORD,
      phone: '+971500099002'
    });
    expectStatus(emailDup, 409);
    expect(emailDup.body.error.message).toMatch(/email/i);

    expect(await counts(owner)).toEqual(before);
  });

  it('replays the same idempotency key and rejects a changed body', async () => {
    const owner = await ownerOf('drv-create-idk');
    const key = driverKey('same');
    const body = { name: 'Replay', email: 'replay@drv-create-idk.test', password: PASSWORD, phone: '+971500099011' };
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', key).send(body);
    expectStatus(first, 201);
    const replay = await owner.post('/api/v1/drivers').set('Idempotency-Key', key).send(body);
    expectStatus(replay, 201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    const changed = await owner.post('/api/v1/drivers').set('Idempotency-Key', key).send({ ...body, name: 'Changed' });
    expectStatus(changed, 409);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await counts(owner)).drivers).toBe(1);
  });

  it('lets only one of two concurrent creates keep a shared phone', async () => {
    const owner = await ownerOf('drv-create-race');
    const payload = { name: 'Race', email: 'race-a@drv-create-race.test', password: PASSWORD, phone: '+971500099021' };
    const [first, second] = await Promise.all([
      owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('race-a')).send(payload),
      owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('race-b')).send({ ...payload, email: 'race-b@drv-create-race.test' })
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect((await counts(owner)).drivers).toBe(1);
  });

  it('rolls back employee and profile when account creation fails', async () => {
    const owner = await ownerOf('drv-create-rollback');
    const before = await counts(owner);
    const spy = vi.spyOn(User, 'create').mockRejectedValueOnce(new Error('forced account failure'));
    const failed = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('acct')).send({
      name: 'Rollback',
      email: 'rollback@drv-create-rollback.test',
      password: PASSWORD,
      phone: '+971500099031'
    });
    spy.mockRestore();
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await counts(owner)).toEqual(before);
  });

  it('rolls back the employee when driver profile creation fails', async () => {
    const owner = await ownerOf('drv-create-profile');
    const before = await counts(owner);
    const spy = vi.spyOn(DriverProfile, 'create').mockRejectedValueOnce(new Error('forced profile failure'));
    const failed = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('profile')).send({
      name: 'Profile Fail',
      email: 'profile@drv-create-profile.test',
      password: PASSWORD
    });
    spy.mockRestore();
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await counts(owner)).toEqual(before);
  });

  it('syncs a linked driver phone edit and blocks login email changes', async () => {
    const owner = await ownerOf('drv-create-edit');
    const created = await owner.post('/api/v1/drivers').set('Idempotency-Key', driverKey('edit')).send({
      name: 'Editable',
      email: 'edit@drv-create-edit.test',
      password: PASSWORD,
      phone: '+971500099041'
    });
    expectStatus(created, 201);
    expectStatus(
      await owner.patch(`/api/v1/drivers/${created.body.data.id}`).send({ phone: '+971500099042', name: 'Edited' }),
      200
    );
    const users = await owner.get('/api/v1/users?limit=100');
    const linked = users.body.data.find((row: { email: string }) => row.email === 'edit@drv-create-edit.test');
    expect(linked.phone).toBe('+971500099042');
    expect(linked.name).toBe('Edited');
    const emailChange = await owner.patch(`/api/v1/drivers/${created.body.data.id}`).send({ email: 'other@drv-create-edit.test' });
    expectStatus(emailChange, 400);
    expect(emailChange.body.error.message).toMatch(/email-change/i);
  });

  it('allows the same phone in another company', async () => {
    const home = await ownerOf('drv-create-ten-a');
    const other = await ownerOf('drv-create-ten-b');
    expectStatus(
      await home.post('/api/v1/drivers').set('Idempotency-Key', driverKey('ten-a')).send({
        name: 'Home',
        email: 'home@drv-create-ten-a.test',
        password: PASSWORD,
        phone: '+971500099051'
      }),
      201
    );
    expectStatus(
      await other.post('/api/v1/drivers').set('Idempotency-Key', driverKey('ten-b')).send({
        name: 'Other',
        email: 'other@drv-create-ten-b.test',
        password: PASSWORD,
        phone: '+971500099051'
      }),
      201
    );
  });

  it('requires an Idempotency-Key', async () => {
    const owner = await ownerOf('drv-create-key');
    const missing = await owner.post('/api/v1/drivers').send({ name: 'No Key', phone: '+971500099061' });
    expectStatus(missing, 400);
  });
});
