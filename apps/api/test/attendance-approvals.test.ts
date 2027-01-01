import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { setAttendanceClock } from '../src/modules/ops/attendance-clock';
import { zonedInstant } from '../src/modules/ops/attendance-rules';
import { assignAlwaysOpenShift, checkInWithSelfie, uploadSelfie } from './helpers';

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
  expectStatus(await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  }), 201);
  return login(`owner@${slug}.test`);
}

afterEach(() => setAttendanceClock(null));

describe('attendance approvals', () => {
  it('returns names and decision metadata, and stores who decided leave', async () => {
    const owner = await ownerOf('att-approve');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Approve', email: 'approve@att-approve.test', password: PASSWORD, phone: '+971500009001' });
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    const worker = await login('approve@att-approve.test');
    const leave = await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-30', to: '2026-12-30', reason: 'Family' });
    expectStatus(leave, 201);
    const pendingLeave = await owner.get('/api/v1/leave');
    expectStatus(pendingLeave, 200);
    const pendingLeaveRow = pendingLeave.body.data.find((row: { id: string }) => row.id === leave.body.data.id);
    expect(pendingLeaveRow.employeeName).toBe('Approve');
    expect(pendingLeaveRow.employeeCode).toBeTruthy();
    expect(pendingLeaveRow.createdAt).toBeTruthy();
    expect(pendingLeaveRow.status).toBe('pending');
    expectStatus(await worker.patch(`/api/v1/leave/${leave.body.data.id}`).send({ status: 'approved' }), 403);
    expectStatus(await owner.patch(`/api/v1/leave/${leave.body.data.id}`).send({ status: 'approved' }), 200);
    const listed = await owner.get('/api/v1/leave');
    const decided = listed.body.data.find((row: { id: string }) => row.id === leave.body.data.id);
    expect(decided.employeeName).toBe('Approve');
    expect(decided.decidedByName).toBe('Olivia Owner');
    expect(decided.decidedAt).toBeTruthy();

    const rejectedLeave = await worker.post('/api/v1/leave').send({ type: 'sick', from: '2026-12-31', to: '2026-12-31', reason: 'Clinic' });
    expectStatus(rejectedLeave, 201);
    expectStatus(await owner.patch(`/api/v1/leave/${rejectedLeave.body.data.id}`).send({ status: 'rejected' }), 200);
    const rejectedRow = (await owner.get('/api/v1/leave')).body.data.find((row: { id: string }) => row.id === rejectedLeave.body.data.id);
    expect(rejectedRow.status).toBe('rejected');
    expect(rejectedRow.decidedByName).toBe('Olivia Owner');
    expect(rejectedRow.decidedAt).toBeTruthy();

    expectStatus(await checkInWithSelfie(worker), 201);
    const sessionId = (await owner.get('/api/v1/attendance')).body.data[0].id as string;
    expectStatus(await owner.post(`/api/v1/attendance/${sessionId}/force-close`).send({ reason: 'Missed checkout' }), 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    const correction = await worker.post(`/api/v1/attendance/${sessionId}/corrections`).send({ requestedCheckOutAt: new Date().toISOString(), reason: 'Forgot' });
    expectStatus(correction, 201);
    expectStatus(await worker.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    expectStatus(await owner.post(`/api/v1/attendance/corrections/${correction.body.data.id}/decide`).send({ decision: 'rejected' }), 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    const correctionApprove = await worker.post(`/api/v1/attendance/${sessionId}/corrections`).send({ requestedCheckOutAt: new Date().toISOString(), reason: 'Forgot again' });
    expectStatus(correctionApprove, 201);
    expectStatus(await owner.post(`/api/v1/attendance/corrections/${correctionApprove.body.data.id}/decide`).send({ decision: 'approved' }), 200);

    const other = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Except', email: 'except@att-approve.test', password: PASSWORD, phone: '+971500009002' });
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 16 * 60, graceMinutes: 10 });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [other.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const exceptWorker = await login('except@att-approve.test');
    setAttendanceClock(() => zonedInstant('2026-12-07', 16 * 60 + 20, 'Asia/Dubai'));
    const selfieAttachmentId = await uploadSelfie(exceptWorker);
    const exceptional = await exceptWorker.post('/api/v1/attendance/exceptions').send({ reason: 'Called back', selfieAttachmentId, lat: 25.2, lng: 55.3, accuracy: 10 });
    expectStatus(exceptional, 201);
    expectStatus(await exceptWorker.post(`/api/v1/attendance/exceptions/${exceptional.body.data.id}/decide`).send({ decision: 'approved' }), 403);
    expectStatus(await owner.post(`/api/v1/attendance/exceptions/${exceptional.body.data.id}/decide`).send({ decision: 'approved' }), 200);

    const rejectDriver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'RejectEx', email: 'rejectex@att-approve.test', password: PASSWORD, phone: '+971500009003' });
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [rejectDriver.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const rejectWorker = await login('rejectex@att-approve.test');
    const rejectSelfie = await uploadSelfie(rejectWorker);
    const rejectedException = await rejectWorker.post('/api/v1/attendance/exceptions').send({ reason: 'Wrong site', selfieAttachmentId: rejectSelfie });
    expectStatus(rejectedException, 201);
    expectStatus(await owner.post(`/api/v1/attendance/exceptions/${rejectedException.body.data.id}/decide`).send({ decision: 'rejected' }), 200);

    const inbox = await owner.get('/api/v1/attendance/exceptions');
    expectStatus(inbox, 200);
    const rejectedCorrectionRow = inbox.body.data.corrections.find((row: { id: string }) => row.id === correction.body.data.id);
    expect(rejectedCorrectionRow.employeeName).toBe('Approve');
    expect(rejectedCorrectionRow.status).toBe('rejected');
    expect(rejectedCorrectionRow.decidedByName).toBe('Olivia Owner');
    expect(rejectedCorrectionRow.decidedAt).toBeTruthy();
    expect(rejectedCorrectionRow.sessionDate).toBeTruthy();
    const approvedCorrectionRow = inbox.body.data.corrections.find((row: { id: string }) => row.id === correctionApprove.body.data.id);
    expect(approvedCorrectionRow.status).toBe('approved');
    expect(approvedCorrectionRow.decidedByName).toBe('Olivia Owner');
    const exceptionRow = inbox.body.data.exceptional.find((row: { id: string }) => row.id === exceptional.body.data.id);
    expect(exceptionRow.employeeName).toBe('Except');
    expect(exceptionRow.selfieAttachmentId).toBeTruthy();
    expect(exceptionRow.decidedAt).toBeTruthy();
    expect(exceptionRow.decidedByName).toBe('Olivia Owner');
    expect(exceptionRow.lat).toBe(25.2);
    const rejectedExceptionRow = inbox.body.data.exceptional.find((row: { id: string }) => row.id === rejectedException.body.data.id);
    expect(rejectedExceptionRow.status).toBe('rejected');
    expect(rejectedExceptionRow.decidedAt).toBeTruthy();
  });

  it('blocks support read-only from deciding attendance requests', async () => {
    await createPlatformUser({ name: 'Platform', email: 'platform-att-support@example.com', password: PASSWORD });
    const platform = await login('platform-att-support@example.com');
    const created = await platform.post('/api/v1/platform/companies').send({
      legalName: 'att-support LLC',
      tradingName: 'att-support',
      slug: 'att-support',
      owner: { name: 'Olivia Owner', email: 'owner@att-support.test', password: PASSWORD }
    });
    expectStatus(created, 201);
    const owner = await login('owner@att-support.test');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Support', email: 'support@att-support.test', password: PASSWORD, phone: '+971500009101' });
    const worker = await login('support@att-support.test');
    const leave = await worker.post('/api/v1/leave').send({ type: 'annual', from: '2026-12-30', to: '2026-12-30' });
    expectStatus(leave, 201);
    const requested = await platform.post(`/api/v1/platform/companies/${created.body.data.id}/support-access`).send({ reason: 'Inspect attendance' });
    expectStatus(requested, 201);
    expectStatus(await owner.post(`/api/v1/support-access/${requested.body.data.id}/decide`).send({ decision: 'approved' }), 200);
    const grant = requested.body.data.id as string;
    expectStatus(await platform.get('/api/v1/leave').set('x-support-access', grant), 200);
    expectStatus(await platform.patch(`/api/v1/leave/${leave.body.data.id}`).set('x-support-access', grant).send({ status: 'approved' }), 403);
    expect(driver.body.data.employeeId).toBeTruthy();
  });
});
