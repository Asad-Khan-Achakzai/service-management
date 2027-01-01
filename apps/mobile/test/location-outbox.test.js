import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatchResults,
  nextLocationBatch,
  pointBelongsTo,
  shouldRetryUpload,
  sortLocationQueue
} from '../src/tracking/queue-logic.js';

const scope = { companyId: 'c1', userId: 'u1' };

test('location queue stays scoped to the signed-in company and user', () => {
  assert.equal(pointBelongsTo({ companyId: 'c1', userId: 'u1' }, scope), true);
  assert.equal(pointBelongsTo({ companyId: 'c2', userId: 'u1' }, scope), false);
  assert.equal(pointBelongsTo({ companyId: 'c1', userId: 'u2' }, scope), false);
});

test('pending points flush in capture order, not insertion accidents', () => {
  const rows = sortLocationQueue([
    { clientPointId: 'b', recordedAt: '2026-12-29T10:00:02.000Z', sequence: 2, state: 'pending' },
    { clientPointId: 'a', recordedAt: '2026-12-29T10:00:01.000Z', sequence: 1, state: 'pending' },
    { clientPointId: 'c', recordedAt: '2026-12-29T10:00:02.000Z', sequence: 3, state: 'pending' }
  ]);
  assert.deepEqual(rows.map(row => row.clientPointId), ['a', 'b', 'c']);
  assert.equal(nextLocationBatch(rows, 2).length, 2);
});

test('partial batch acknowledgements keep rejected points pending', () => {
  const updated = applyBatchResults(
    [
      { clientPointId: 'a', state: 'pending' },
      { clientPointId: 'b', state: 'pending' }
    ],
    [
      { clientPointId: 'a', accepted: true },
      { clientPointId: 'b', accepted: false, reason: 'no_service_membership' }
    ]
  );
  assert.equal(updated[0].state, 'uploaded');
  assert.equal(updated[1].state, 'pending');
  assert.equal(updated[1].lastError, 'no_service_membership');
});

test('auth and network failures stay retryable so delayed uploads survive', () => {
  assert.equal(shouldRetryUpload({ network: true }), true);
  assert.equal(shouldRetryUpload({ status: 401 }), true);
  assert.equal(shouldRetryUpload({ status: 503 }), true);
  assert.equal(shouldRetryUpload({ status: 400 }), false);
});
