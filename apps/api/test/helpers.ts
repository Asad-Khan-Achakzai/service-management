import { Types } from 'mongoose';
import type { TenantContext } from '../src/core/db/tenant-context';

export function systemContext(companyId: Types.ObjectId): TenantContext {
  return { companyId, actor: { type: 'system', label: 'test' } };
}

export function userContext(companyId: Types.ObjectId, userId = 'u1'): TenantContext {
  return { companyId, actor: { type: 'user', id: userId, label: `user:${userId}` } };
}

export function newCompanyId(): Types.ObjectId {
  return new Types.ObjectId();
}

export const TEST_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export async function uploadSelfie(agent: { post: (path: string) => any }): Promise<string> {
  const uploaded = await agent.post('/api/v1/files').send({
    mime: 'image/png',
    dataBase64: TEST_PNG_BASE64,
    category: 'selfie'
  });
  if (uploaded.status !== 201 || !uploaded.body.data?.id) {
    throw new Error(`Selfie upload failed: ${uploaded.status} ${JSON.stringify(uploaded.body)}`);
  }
  return uploaded.body.data.id;
}

type TestAgent = {
  post: (path: string) => any;
};

export async function checkInWithSelfie(agent: TestAgent, body: Record<string, unknown> = {}) {
  const selfieAttachmentId = await uploadSelfie(agent);
  return agent.post('/api/v1/driver/check-in').set('Idempotency-Key', `checkin-${selfieAttachmentId}`).send({ ...body, selfieAttachmentId });
}

export async function checkOutWithKey(agent: TestAgent, key = `checkout-${Date.now()}-${Math.random()}`) {
  return agent.post('/api/v1/driver/check-out').set('Idempotency-Key', key).send({});
}

export async function assignAlwaysOpenShift(owner: TestAgent, employeeIds: string[]) {
  const shift = await owner.post('/api/v1/shifts').send({
    name: `Always ${Date.now()}-${Math.random().toString(16).slice(2)}`,
    startMinutes: 0,
    endMinutes: 1439,
    graceMinutes: 0
  });
  if (shift.status !== 201 || !shift.body.data?.id) {
    throw new Error(`Shift create failed: ${shift.status} ${JSON.stringify(shift.body)}`);
  }
  const assigned = await owner.post('/api/v1/shift-assignments').send({
    shiftId: shift.body.data.id,
    employeeIds,
    workingDays: [0, 1, 2, 3, 4, 5, 6],
    effectiveFrom: '2020-01-01'
  });
  if (assigned.status !== 201) {
    throw new Error(`Shift assign failed: ${assigned.status} ${JSON.stringify(assigned.body)}`);
  }
  return shift.body.data.id;
}
