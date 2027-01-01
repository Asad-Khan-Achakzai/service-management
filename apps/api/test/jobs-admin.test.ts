import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { enqueueDailyCompanyJobs } from '../src/modules/ops/ops.routes';
import { enqueueJob, claimJob, failJob } from '../src/core/queue/work-queue';
import { processOneJob } from '../src/core/queue/worker';
import { Job } from '../src/core/queue/work-queue.model';
import { Expense, ServiceAssignment } from '../src/modules/ops/models';
import { LocationHistory } from '../src/modules/ops/models';
import { runAsSystem } from '../src/core/db/tenant-context';
import mongoose, { Types } from 'mongoose';
import { assignAlwaysOpenShift, checkInWithSelfie } from './helpers';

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
  return { platform, owner, companyId: created.body.data.id as string };
}

describe('background jobs administration', () => {
  it('creates and processes invitation and password-reset email jobs without exposing payloads', async () => {
    const { platform, owner, companyId } = await bootstrap('jobs-a');
    const roles = await owner.get('/api/v1/roles');
    const manager = roles.body.data.find((item: { name: string }) => item.name === 'Manager');
    const invited = await owner.post('/api/v1/invitations').send({
      name: 'Invited Manager',
      email: 'invitee@jobs-a.test',
      roleId: manager.id
    });
    expect([201, 202]).toContain(invited.status);

    const inviteJob = await Job.findOne({ type: 'email.send', companyId });
    expect(inviteJob).toBeTruthy();
    for (let i = 0; i < 10; i += 1) {
      const current = await Job.findById(inviteJob!._id);
      if (current?.status === 'succeeded') break;
      expect(await processOneJob()).toBe(true);
    }
    expect((await Job.findById(inviteJob!._id))!.status).toBe('succeeded');

    const forgot = await request(app).post('/api/v1/auth/password/forgot').send({
      email: 'owner@jobs-a.test'
    });
    expectStatus(forgot, 200);
    const resetJob = await Job.findOne({ type: 'email.send', 'payload.subject': 'Reset your password' });
    expect(resetJob).toBeTruthy();
    expect(String((resetJob!.payload as { text?: string }).text)).toContain('token=');
    while (await processOneJob()) {
      /* drain */
    }

    const listed = await platform.get('/api/v1/platform/jobs');
    expectStatus(listed, 200);
    expect(listed.body.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(listed.body)).not.toContain('token=');
    expect(listed.body.data.every((row: { payload?: unknown }) => row.payload === undefined)).toBe(true);
    expect(listed.body.data[0].createdAt).toBeTruthy();
  });

  it('expires an unaccepted dispatch offer and generates a due recurring expense once', async () => {
    const { owner, companyId } = await bootstrap('jobs-b');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    expectStatus(seeded, 200);
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Job Customer', phone: '+971500000221' });
    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 50001' });
    expectStatus(vehicle, 201);
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Job Driver',
      email: 'driver@jobs-b.test',
      password: PASSWORD,
      phone: '+971500000222'
    });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('driver@jobs-b.test', 'jobs-b');
    expectStatus(await checkInWithSelfie(worker), 201);
    const service = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      location: { address: 'Test Road', lat: 25.2, lng: 55.27 }
    });
    expectStatus(service, 201);
    const submitted = await owner.post(`/api/v1/services/${service.body.data.id}/submit`).send({ version: 0 });
    expectStatus(submitted, 200);
    const assigned = await owner.post(`/api/v1/services/${service.body.data.id}/assign`).set('Idempotency-Key', 'assign-jobs-b').send({
      driverId: driver.body.data.id,
      version: submitted.body.data.version
    });
    expectStatus(assigned, 200);
    const offerJob = await Job.findOne({ type: 'dispatch.offer_timeout', companyId });
    expect(offerJob).toBeTruthy();
    // Move both clocks: an offer never expires before its own deadline, even if the job runs early.
    const past = new Date(Date.now() - 1000);
    await ServiceAssignment.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(assigned.body.data.id)) }, { $set: { expiresAt: past } });
    await Job.updateOne({ _id: offerJob!._id }, { $set: { runAt: past } });
    for (let i = 0; i < 10; i += 1) {
      const current = await Job.findById(offerJob!._id);
      if (current?.status === 'succeeded') break;
      expect(await processOneJob()).toBe(true);
    }
    expect((await Job.findById(offerJob!._id))!.status).toBe('succeeded');
    const after = await owner.get(`/api/v1/services/${service.body.data.id}`);
    expect(after.body.data.status).toBe('pending_assignment');

    const category = await owner.post('/api/v1/expense-categories').send({ name: 'Rent', ledgerCode: '5200' });
    expectStatus(category, 201);
    expectStatus(
      await owner.post('/api/v1/recurring-expenses').send({
        categoryId: category.body.data.id,
        amountMinor: 1500,
        description: 'Office rent',
        dayOfMonth: 1
      }),
      201
    );
    await enqueueJob({ type: 'expenses.recur', companyId, payload: {}, dedupKey: `recur-test:${companyId}` });
    expect(await processOneJob()).toBe(true);
    const firstCount = await runAsSystem(companyId, 'test', async () => Expense.countDocuments({ description: { $regex: '^recurring:' } }));
    expect(firstCount).toBe(1);
    await enqueueJob({ type: 'expenses.recur', companyId, payload: {}, dedupKey: `recur-test-2:${companyId}` });
    expect(await processOneJob()).toBe(true);
    const secondCount = await runAsSystem(companyId, 'test', async () => Expense.countDocuments({ description: { $regex: '^recurring:' } }));
    expect(secondCount).toBe(1);
  });

  it('runs ledger integrity, purges old locations, and keeps recent ones', async () => {
    const { platform, owner, companyId } = await bootstrap('jobs-c');
    await enqueueJob({ type: 'ledger.integrity', companyId, payload: {} });
    expect(await processOneJob()).toBe(true);
    const integrity = await Job.findOne({ type: 'ledger.integrity', companyId });
    expect(integrity!.status).toBe('succeeded');
    expect((integrity!.result as { ok?: boolean } | null)?.ok).toBe(true);

    const listed = await platform.get('/api/v1/platform/jobs?status=succeeded');
    const row = listed.body.data.find((item: { type: string }) => item.type === 'ledger.integrity');
    expect(row.result.ok).toBe(true);

    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({
      name: 'Track Driver',
      email: 'track@jobs-c.test',
      password: PASSWORD
    });
    await runAsSystem(companyId, 'test', async () => {
      await LocationHistory.create({
        driverId: driver.body.data.id,
        coordinates: [55.27, 25.2],
        recordedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
      });
      await LocationHistory.create({
        driverId: driver.body.data.id,
        coordinates: [55.28, 25.21],
        recordedAt: new Date()
      });
    });
    await enqueueJob({ type: 'tracking.purge', companyId, payload: {} });
    expect(await processOneJob()).toBe(true);
    const remaining = await runAsSystem(companyId, 'test', async () => LocationHistory.find({}).lean());
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.recordedAt.getTime()).toBeGreaterThan(Date.now() - 24 * 60 * 60 * 1000);
  });

  it('retries a failing job, marks it dead, requeues it, and refuses company users', async () => {
    const { platform, owner } = await bootstrap('jobs-d');
    await enqueueJob({ type: 'test.missing_handler', payload: { secret: 'nope' }, maxAttempts: 2 });
    expect(await processOneJob()).toBe(true);
    let job = await Job.findOne({ type: 'test.missing_handler' });
    expect(job!.status).toBe('queued');
    expect(job!.attempts).toBe(1);
    expect(job!.lastError).toContain('No handler registered');

    await Job.updateOne({ _id: job!._id }, { $set: { runAt: new Date(Date.now() - 1000) } });
    expect(await processOneJob()).toBe(true);
    job = await Job.findById(job!._id);
    expect(job!.status).toBe('dead');
    expect(job!.attempts).toBe(2);

    const listed = await platform.get('/api/v1/platform/jobs?status=dead');
    expect(listed.body.data[0].lastError).toContain('No handler registered');
    expect(JSON.stringify(listed.body)).not.toContain('nope');

    expectStatus(await platform.post(`/api/v1/platform/jobs/${String(job!._id)}/requeue`).send({}), 200);
    const requeued = await Job.findById(job!._id);
    expect(requeued!.status).toBe('queued');
    expect(requeued!.attempts).toBe(0);

    expectStatus(await owner.get('/api/v1/platform/jobs'), 403);
    expectStatus(await owner.post(`/api/v1/platform/jobs/${String(job!._id)}/requeue`).send({}), 403);
  });

  it('enqueues scheduled company jobs once per day and reclaims an expired lease', async () => {
    const { companyId } = await bootstrap('jobs-e');
    await enqueueDailyCompanyJobs();
    await enqueueDailyCompanyJobs();
    const day = new Date().toISOString().slice(0, 10);
    expect(await Job.countDocuments({ dedupKey: `purge:${day}:${companyId}` })).toBe(1);
    expect(await Job.countDocuments({ type: 'ledger.integrity', companyId })).toBe(1);

    await enqueueJob({ type: 'noop-lease' });
    const first = await claimJob(10);
    expect(first).not.toBeNull();
    await new Promise(resolve => setTimeout(resolve, 40));
    const second = await claimJob();
    expect(String(second!._id)).toBe(String(first!._id));
    expect(second!.attempts).toBe(2);
    await failJob(second!, new Error('lease recovered'));
    void Types;
  });
});
