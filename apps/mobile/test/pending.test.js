import test from 'node:test';
import assert from 'node:assert/strict';
import { completeReconcile, reuseKey } from '../src/pending.js';

test('timeout recovery treats pending_review and completed as committed', () => {
  assert.equal(completeReconcile('pending_review'), 'committed');
  assert.equal(completeReconcile('completed'), 'committed');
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
