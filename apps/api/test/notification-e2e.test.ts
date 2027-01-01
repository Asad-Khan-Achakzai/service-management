import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { drainOutbox } from '../src/core/outbox/relay';
import { processOneJob } from '../src/core/queue/worker';
import { PushDelivery, PushDevice } from '../src/modules/notifications/push.models';
import { checkReceipts, dispatchPushes } from '../src/modules/notifications/push-dispatcher';
import { app, assign, expectStatus, inbox, login, newCompany, newDriver, newService, PASSWORD, respond, serviceNow, unique, type Agent, type TestCompany } from './dispatch-fixture';
import { fakeExpo, pushOff, pushOn, readyPhone, type FakeExpo } from './push-fixture';

async function drainJobs() {
  for (let guard = 0; guard < 20 && (await processOneJob()); guard += 1);
}

async function typesOf(agent: Agent) {
  await drainOutbox();
  return (await inbox(agent)).map(row => row.type);
}

async function inviteManager(company: TestCompany, email: string) {
  const roles = await company.owner.get('/api/v1/roles');
  const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
  const invite = await company.owner.post('/api/v1/invitations').send({ name: 'Mia Manager', email, roleId: managerRole.id });
  expectStatus(invite, 201);
  expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invite.body.data.devToken, name: 'Mia Manager', password: PASSWORD }), 200);
  return { agent: await login(email), role: managerRole };
}

describe('notification end-to-end scenarios', () => {
  let expo: FakeExpo;
  beforeEach(() => {
    expo = fakeExpo();
    pushOn();
  });
  afterEach(() => pushOff());

  it('1 assignment: the driver is offered the job and the assigner hears the acceptance', async () => {
    const company = await newCompany('e2e-assign');
    const driver = await newDriver(company, 'Sami');
    const offer = await assign(company, await newService(company), driver);
    expect(await typesOf(driver.agent)).toContain('dispatch.offered');
    expectStatus(await respond(driver, offer, { decision: 'accepted' }), 200);
    expect(await typesOf(company.owner)).toContain('dispatch.accepted');
  });

  it('2 rejection: the assigner is told and the job returns to pending assignment', async () => {
    const company = await newCompany('e2e-reject');
    const driver = await newDriver(company, 'Sami');
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    expectStatus(await respond(driver, offer, { decision: 'rejected', reason: 'Too far' }), 200);
    expect(await typesOf(company.owner)).toContain('dispatch.rejected');
    expect((await serviceNow(company, service.id)).status).toBe('pending_assignment');
  });

  it('3 review: reviewers hear a completed job and the driver hears a return', async () => {
    const company = await newCompany('e2e-review');
    const driver = await newDriver(company, 'Sami');
    const service = await newService(company);
    const assignmentId = await assign(company, service, driver);
    expectStatus(await respond(driver, assignmentId, { decision: 'accepted' }), 200);
    let version = (await serviceNow(company, service.id)).version as number;
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      const moved = await driver.agent.post(`/api/v1/driver/services/${service.id}/advance`).send({ to, version });
      expectStatus(moved, 200);
      version = moved.body.data.version;
    }
    const completed = await driver.agent.post(`/api/v1/driver/services/${service.id}/complete`).set('Idempotency-Key', unique('complete')).send({
      version,
      payments: [{ sourceKey: unique('cash'), amountMinor: 8000, method: 'cash', receiverType: 'driver' }]
    });
    expectStatus(completed, 200);
    expect(await typesOf(company.owner)).toContain('service.review_required');
    expectStatus(await company.owner.post(`/api/v1/services/${service.id}/return`).send({ version: completed.body.data.service.version, reason: 'Photo unclear' }), 200);
    expect(await typesOf(driver.agent)).toContain('service.returned');
  });

  it('4 attendance approval: managers hear the request and the employee hears the decision', async () => {
    const company = await newCompany('e2e-att');
    const driver = await newDriver(company, 'Sami');
    const leave = await driver.agent.post('/api/v1/leave').send({ type: 'annual', from: '2027-03-01', to: '2027-03-02', reason: 'Family' });
    expectStatus(leave, 201);
    expect(await typesOf(company.owner)).toContain('leave.requested');
    expectStatus(await company.owner.patch(`/api/v1/leave/${leave.body.data.id}`).send({ status: 'approved' }), 200);
    expect(await typesOf(driver.agent)).toContain('leave.decided');
    expect((await inbox(company.owner)).filter(row => row.type === 'leave.decided')).toHaveLength(0);
  });

  it('5 expense: submitter and posters are told, the approver is not', async () => {
    const company = await newCompany('e2e-exp');
    const submitter = await inviteManager(company, `mia@${company.slug}.test`);
    const poster = await inviteManager(company, `pat@${company.slug}.test`);
    expectStatus(
      await company.owner.patch(`/api/v1/roles/${submitter.role.id}`).send({ permissionKeys: [...submitter.role.permissionKeys, 'expenses.post'] }),
      200
    );
    const category = await company.owner.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    expectStatus(category, 201);
    const created = await submitter.agent.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 1500, description: 'Diesel' });
    expectStatus(created, 201);
    expect(await typesOf(company.owner)).toContain('expense.submitted');
    expect(await typesOf(submitter.agent)).not.toContain('expense.submitted');

    expectStatus(await company.owner.post(`/api/v1/expenses/${created.body.data.id}/approve`).send({}), 200);
    expect(await typesOf(submitter.agent)).toContain('expense.approved');
    expect(await typesOf(poster.agent)).toContain('expense.ready_to_post');
    expect(await typesOf(company.owner)).not.toContain('expense.approved');
    expect(await typesOf(company.owner)).not.toContain('expense.ready_to_post');
  });

  it('6 immutable announcement: publish reaches the frozen audience and withdraw hides it', async () => {
    const company = await newCompany('e2e-ann');
    const other = await newCompany('e2e-ann-other');
    const driver = await newDriver(company, 'Sami');
    const draft = await company.owner.post('/api/v1/announcements').send({
      title: 'Depot closed',
      body: 'The depot closes at 6.',
      audience: { kind: 'all' }
    });
    expectStatus(draft, 201);
    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/publish`).send({}), 200);
    expectStatus(
      await company.owner.patch(`/api/v1/announcements/${draft.body.data.id}`).send({
        title: 'Changed',
        body: 'Nope',
        audience: { kind: 'all' }
      }),
      422
    );
    await drainJobs();
    await drainOutbox();
    expect((await inbox(driver.agent)).some(row => row.type === 'announcement.published')).toBe(true);
    expect((await inbox(other.owner)).some(row => row.type === 'announcement.published')).toBe(false);
    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/withdraw`).send({}), 200);
    expect((await inbox(driver.agent)).some(row => row.type === 'announcement.published')).toBe(false);
  });

  it('7 push off with in-app on: the inbox keeps the item and no phone is queued', async () => {
    const company = await newCompany('e2e-pref');
    const email = `mia@${company.slug}.test`;
    const manager = await inviteManager(company, email);
    await readyPhone(expo, email);
    expectStatus(await manager.agent.patch('/api/v1/notifications/preferences').send({ categories: { expense: { push: false, inApp: true } } }), 200);
    const category = await company.owner.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    const created = await manager.agent.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 900, description: 'Oil' });
    expectStatus(created, 201);
    expectStatus(await company.owner.post(`/api/v1/expenses/${created.body.data.id}/approve`).send({}), 200);
    expect(await typesOf(manager.agent)).toContain('expense.approved');
    const note = (await inbox(manager.agent)).find(row => row.type === 'expense.approved');
    expect(note).toBeTruthy();
    expect(await PushDelivery.findOne({ notificationId: note!.id })).toMatchObject({ status: 'skipped', reason: 'category_disabled' });
    await dispatchPushes();
    expect(expo.sent.filter(message => message.data?.kind === 'notification')).toHaveLength(0);
  });

  it('8 Expo failure and recovery: a temporary error retries and then accepts', async () => {
    const company = await newCompany('e2e-retry');
    const email = `mia@${company.slug}.test`;
    const manager = await inviteManager(company, email);
    await readyPhone(expo, email);
    expo.reply({ kind: 'retry', code: 'NetworkError', uncertain: true });
    const category = await company.owner.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    const created = await manager.agent.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 900, description: 'Oil' });
    expectStatus(created, 201);
    expectStatus(await company.owner.post(`/api/v1/expenses/${created.body.data.id}/approve`).send({}), 200);
    await drainOutbox();
    await dispatchPushes();
    expect(await PushDelivery.findOne({ status: 'retry_wait' })).toMatchObject({ attempts: 1 });
    expo.accept();
    await PushDelivery.updateMany({ nextAttemptAt: { $ne: null } }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await dispatchPushes();
    const accepted = await PushDelivery.findOne({ status: 'accepted' });
    expect(accepted).toBeTruthy();
    expo.receipts.set(accepted!.ticketId!, { kind: 'ok' });
    await PushDelivery.updateOne({ _id: accepted!._id }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await checkReceipts();
    expect(await PushDelivery.findById(accepted!._id)).toMatchObject({ status: 'provider_confirmed' });
  });

  it('9 tenant isolation: another company never sees the offer or the announcement', async () => {
    const company = await newCompany('e2e-ten');
    const other = await newCompany('e2e-ten-other');
    const driver = await newDriver(company, 'Sami');
    await assign(company, await newService(company), driver);
    const draft = await company.owner.post('/api/v1/announcements').send({ title: 'Only here', body: 'Internal', audience: { kind: 'all' } });
    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/publish`).send({}), 200);
    await drainJobs();
    await drainOutbox();
    expect(await typesOf(other.owner)).not.toContain('dispatch.offered');
    expect(await typesOf(other.owner)).not.toContain('announcement.published');
    expect((await other.owner.get('/api/v1/notifications/health')).status).toBe(200);
    expect((await other.owner.get('/api/v1/announcements')).body.data).toEqual([]);
  });

  it('10 device revocation: logout ends that phone and waiting pushes are skipped', async () => {
    const company = await newCompany('e2e-rev');
    const email = `mia@${company.slug}.test`;
    const manager = await inviteManager(company, email);
    const phone = await readyPhone(expo, email);
    const category = await company.owner.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    const created = await manager.agent.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 900, description: 'Oil' });
    expectStatus(created, 201);
    expectStatus(await company.owner.post(`/api/v1/expenses/${created.body.data.id}/approve`).send({}), 200);
    await drainOutbox();
    expectStatus(await phone.call('post', '/auth/logout'), 200);
    expect((await PushDevice.findById(phone.id))!.status).toBe('revoked');
    await dispatchPushes();
    expect(expo.to(phone.token, 'notification')).toHaveLength(0);
    expect((await PushDelivery.findOne({ pushDeviceId: phone.id }))!.status).toBe('skipped');
  });
});
