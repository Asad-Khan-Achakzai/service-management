import test from 'node:test';
import assert from 'node:assert/strict';
import { completeReconcile, pendingBelongsTo, reuseKey } from '../src/pending.js';

test('status beyond target is not treated as confirmation of this completion', () => {
  assert.equal(completeReconcile('pending_review'), 'reconcile');
  assert.equal(completeReconcile('completed'), 'reconcile');
});

test('timeout recovery retries only while the job is still in progress', () => {
  assert.equal(completeReconcile('in_progress'), 'retry');
  assert.equal(completeReconcile('accepted'), 'unknown');
  assert.equal(completeReconcile(null), 'unknown');
});

test('retry reuses the original idempotency key', () => {
  assert.equal(reuseKey({ key: 'original-key' }, () => 'new-key'), 'original-key');
  assert.equal(reuseKey(null, () => 'new-key'), 'new-key');
});

test('pending operations cannot be applied to another company or user', () => {
  const row = { userId: 'user-a', companyId: 'company-a' };
  assert.equal(pendingBelongsTo(row, { userId: 'user-a', companyId: 'company-a' }), true);
  assert.equal(pendingBelongsTo(row, { userId: 'user-b', companyId: 'company-a' }), false);
  assert.equal(pendingBelongsTo(row, { userId: 'user-a', companyId: 'company-b' }), false);
  assert.equal(pendingBelongsTo(row, null), false);
});
