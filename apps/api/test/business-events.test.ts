import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { runAsSystem } from '../src/core/db/tenant-context';
import { drainOutbox } from '../src/core/outbox/relay';
import { Notification } from '../src/modules/access/models';
import { publishDocumentExpiry } from '../src/modules/notifications/document-expiry';
import { isStillRelevant } from '../src/modules/notifications/relevance';
import { app, assign, expectStatus, inbox, login, newCompany, newDriver, newService, PASSWORD, respond, serviceNow, unique, type Agent, type TestCompany } from './dispatch-fixture';

const typesOf = async (agent: Agent) => {
  await drainOutbox();
  return (await inbox(agent)).map(row => row.type);
};

async function inviteManager(company: TestCompany, email: string) {
  const roles = await company.owner.get('/api/v1/roles');
  const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
  const invite = await company.owner.post('/api/v1/invitations').send({ name: 'Mia Manager', email, roleId: managerRole.id });
  expectStatus(invite, 201);
  expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invite.body.data.devToken, name: 'Mia Manager', password: PASSWORD }), 200);
  return login(email);
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

describe('business event recipients', () => {
  it('tells attendance managers about leave and the requester about the decision', async () => {
    const company = await newCompany('bev-leave');
    const other = await newCompany('bev-leave-other');
    const driver = await newDriver(company, 'Sami');
    const leave = await driver.agent.post('/api/v1/leave').send({ type: 'annual', from: '2027-02-01', to: '2027-02-02', reason: 'Family' });
    expectStatus(leave, 201);
    expect(await typesOf(company.owner)).toContain('leave.requested');
    expect(await typesOf(driver.agent)).not.toContain('leave.requested');
    expect(await typesOf(other.owner)).not.toContain('leave.requested');

    expectStatus(await company.owner.patch(`/api/v1/leave/${leave.body.data.id}`).send({ status: 'approved' }), 200);
    expect(await typesOf(driver.agent)).toContain('leave.decided');
    expect((await inbox(company.owner)).filter(row => row.type === 'leave.decided')).toHaveLength(0);
  });

  it('routes expense submit, approve and ready-to-post to the right people', async () => {
    const company = await newCompany('bev-exp');
    const managerEmail = `mia@${company.slug}.test`;
    const manager = await inviteManager(company, managerEmail);
    const category = await company.owner.post('/api/v1/expense-categories').send({ name: 'Fuel', ledgerCode: '5200' });
    expectStatus(category, 201);
    const created = await manager.post('/api/v1/expenses').send({ categoryId: category.body.data.id, amountMinor: 1500, description: 'Diesel' });
    expectStatus(created, 201);
    expect(await typesOf(company.owner)).toContain('expense.submitted');
    expect(await typesOf(manager)).not.toContain('expense.submitted');

    expectStatus(await company.owner.post(`/api/v1/expenses/${created.body.data.id}/approve`).send({}), 200);
    expect(await typesOf(manager)).toContain('expense.approved');
    expect(await typesOf(company.owner)).not.toContain('expense.ready_to_post');
  });

  it('asks reviewers to review a completed service and tells the driver when it is returned', async () => {
    const company = await newCompany('bev-svc');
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
    expect(completed.body.data.service.status).toBe('pending_review');
    expect(await typesOf(company.owner)).toContain('service.review_required');
    expect(await typesOf(driver.agent)).not.toContain('service.review_required');

    expectStatus(await company.owner.post(`/api/v1/services/${service.id}/return`).send({ version: completed.body.data.service.version, reason: 'Photo unclear' }), 200);
    expect(await typesOf(driver.agent)).toContain('service.returned');
  });

  it('reminds document managers and the employee, then drops a superseded reminder', async () => {
    const company = await newCompany('bev-doc');
    const driver = await newDriver(company, 'Sami');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const expiry = addDays(today, 7);
    const created = await company.owner.post('/api/v1/documents').send({
      ownerType: 'employee',
      ownerId: driver.employeeId,
      documentType: 'licence',
      expiryDate: expiry
    });
    expectStatus(created, 201);
    await runAsSystem(company.companyId, 'test', () => publishDocumentExpiry());
    await drainOutbox();
    const ownerNotes = (await inbox(company.owner)).filter(row => row.type === 'document.expiring');
    const driverNotes = (await inbox(driver.agent)).filter(row => row.type === 'document.expiring');
    expect(ownerNotes.length).toBeGreaterThan(0);
    expect(driverNotes.length).toBeGreaterThan(0);

    await runAsSystem(company.companyId, 'test', () => publishDocumentExpiry());
    await drainOutbox();
    expect((await inbox(company.owner)).filter(row => row.type === 'document.expiring')).toHaveLength(ownerNotes.length);

    const renewed = await company.owner.post('/api/v1/documents').send({
      ownerType: 'employee',
      ownerId: driver.employeeId,
      documentType: 'licence',
      expiryDate: addDays(today, 400)
    });
    expectStatus(renewed, 201);
    const relevant = await runAsSystem(company.companyId, 'test', () =>
      isStillRelevant({ type: 'document.expiring', subjectKey: `document:${created.body.data.id}`, context: { documentId: created.body.data.id, expiryDate: expiry } })
    );
    expect(relevant).toBe(false);
  });

  it('tells the affected user and company admins when a password changes', async () => {
    const company = await newCompany('bev-sec');
    const driver = await newDriver(company, 'Sami');
    expectStatus(await driver.agent.post('/api/v1/auth/password/change').send({ current: PASSWORD, next: 'correct-horse-2' }), 200);
    await drainOutbox();
    expect((await inbox(driver.agent)).some(row => row.type === 'account.security')).toBe(true);
    expect((await inbox(company.owner)).some(row => row.type === 'account.security')).toBe(true);
    expect(await runAsSystem(company.companyId, 'test', async () => Notification.countDocuments({ type: 'account.security' }))).toBeGreaterThan(1);
  });

  it('covers attendance, fleet, authorization and approval decisions', async () => {
    const company = await newCompany('bev-rest');
    const driver = await newDriver(company, 'Sami');
    expect(await typesOf(driver.agent)).toContain('shift.assigned');

    const attendance = await driver.agent.get('/api/v1/driver/attendance');
    const sessionId = attendance.body.data[0].id as string;
    expectStatus(await company.owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({ reason: 'Missed checkout' }), 200);
    expect(await typesOf(driver.agent)).toContain('attendance.closed');

    const correction = await driver.agent.post(`/api/v1/attendance/${sessionId}/corrections`).send({ requestedCheckOutAt: new Date().toISOString(), reason: 'Forgot' });
    expectStatus(correction, 201);
    expect(await typesOf(company.owner)).toContain('attendance.correction_requested');
    expectStatus(await company.owner.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'rejected' }), 200);
    expect(await typesOf(driver.agent)).toContain('attendance.correction_decided');

    const manager = await inviteManager(company, `mia@${company.slug}.test`);
    const vehicle = await company.owner.post('/api/v1/fleet/vehicles').send({ name: 'Van 1', registration: unique('VAN') });
    expectStatus(vehicle, 201);
    expectStatus(await company.owner.patch(`/api/v1/fleet/vehicles/${vehicle.body.data.id}`).send({ assignedDriverId: driver.id }), 200);
    expect(await typesOf(driver.agent)).toContain('vehicle.assigned');
    expectStatus(await company.owner.post(`/api/v1/fleet/vehicles/${vehicle.body.data.id}/incidents`).send({ description: 'Mirror cracked', severity: 'low' }), 201);
    expect(await typesOf(manager)).toContain('vehicle.incident');
    expect(await typesOf(company.owner)).not.toContain('vehicle.incident');

    const startsAt = new Date(Date.now() + 60_000).toISOString();
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const auth = await company.owner.post('/api/v1/operational-authorizations').send({ employeeId: driver.employeeId, reason: 'Cover', startsAt, expiresAt });
    expectStatus(auth, 201);
    expect(await typesOf(driver.agent)).toContain('authorization.changed');

    const roles = await company.owner.get('/api/v1/roles');
    const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
    expectStatus(await company.owner.patch(`/api/v1/roles/${managerRole.id}`).send({ permissionKeys: [...managerRole.permissionKeys, 'managers.create'] }), 200);
    expectStatus(await company.owner.patch('/api/v1/company/settings').send({ managerCreation: 'owner_approval' }), 200);
    const pending = await manager.post('/api/v1/invitations').send({ name: 'Ned', email: `ned@${company.slug}.test`, roleId: managerRole.id });
    expectStatus(pending, 202);
    expect(await typesOf(company.owner)).toContain('approval.requested');
    expectStatus(await company.owner.post(`/api/v1/approvals/${pending.body.data.approval.id}/decide`).set('Idempotency-Key', unique('approval')).send({ decision: 'rejected' }), 200);
    expect(await typesOf(manager)).toContain('approval.decided');
  });
});
