import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheFreshness,
  canQueueOffline,
  confirmAdvanceFromEvents,
  confirmCompleteFromReplay,
  honorsIdempotency,
  idempotencyLikelyExpired,
  isOnlineOnlyKind,
  nextBackoffMs,
  pendingBelongsTo,
  pendingBodiesMatch,
  postExpiryCompleteOutcome,
  shouldKeepLocalMedia,
  sortFifo,
  threadVersion
} from '../src/offline/logic.js';

test('idempotency is honored only on endpoints that call runIdempotent', () => {
  assert.equal(honorsIdempotency('/driver/services/abc/complete'), true);
  assert.equal(honorsIdempotency('/services/intake'), true);
  assert.equal(honorsIdempotency('/services/abc/assign'), true);
  assert.equal(honorsIdempotency('/driver/services/abc/advance'), false);
  assert.equal(honorsIdempotency('/driver/check-in'), true);
  assert.equal(honorsIdempotency('/driver/check-out'), true);
  assert.equal(honorsIdempotency('/files'), false);
});

test('changed intake bodies are not treated as the same pending create', () => {
  assert.equal(pendingBodiesMatch({ intent: 'queue', title: 'A' }, { intent: 'queue', title: 'A' }), true);
  assert.equal(pendingBodiesMatch({ intent: 'queue', title: 'A' }, { intent: 'queue', title: 'B' }), false);
});

test('attendance and offers stay online-only', () => {
  assert.equal(isOnlineOnlyKind('check-in'), true);
  assert.equal(isOnlineOnlyKind('offer'), true);
  assert.equal(canQueueOffline('advance'), true);
  assert.equal(canQueueOffline('complete'), true);
  assert.equal(canQueueOffline('check-in'), false);
});

test('advance is confirmed only when the client op id is on a server event', () => {
  assert.equal(confirmAdvanceFromEvents([{ toStatus: 'en_route' }], 'op-1', 'en_route'), 'conflict');
  assert.equal(confirmAdvanceFromEvents([{ clientEventId: 'op-1', toStatus: 'en_route' }], 'op-1', 'en_route'), 'confirmed');
  assert.equal(confirmAdvanceFromEvents([{ clientEventId: 'other', toStatus: 'arrived' }], 'op-1', 'en_route'), 'conflict');
});

test('completion confirmation requires links, not status alone', () => {
  assert.equal(confirmCompleteFromReplay({ service: { status: 'completed' } }), false);
  assert.equal(confirmCompleteFromReplay({ service: { status: 'completed' }, links: [{ id: 'pay-1' }] }), true);
});

test('post-expiry completion does not treat completed status as recovered ids', () => {
  assert.equal(postExpiryCompleteOutcome({
    errorCode: 'INVALID_TRANSITION',
    serviceStatus: 'completed',
    events: [],
    clientOpId: 'complete-1'
  }), 'reconcile');
  assert.equal(postExpiryCompleteOutcome({
    errorCode: 'INVALID_TRANSITION',
    serviceStatus: 'completed',
    events: [{ clientEventId: 'complete-1', links: ['pay-1'] }],
    clientOpId: 'complete-1'
  }), 'confirmed');
});

test('fifo ordering and version threading stay per entity', () => {
  const rows = sortFifo([
    { entityId: 'b', createdAt: '2026-01-02' },
    { entityId: 'a', createdAt: '2026-01-03' },
    { entityId: 'a', createdAt: '2026-01-01' }
  ]);
  assert.deepEqual(rows.map(row => `${row.entityId}:${row.createdAt}`), ['a:2026-01-01', 'a:2026-01-03', 'b:2026-01-02']);
  assert.equal(threadVersion({ to: 'arrived', version: 1 }, 4).version, 4);
});

test('backoff caps at five minutes and expiry is thirty days', () => {
  assert.equal(nextBackoffMs(0), 1000);
  assert.equal(nextBackoffMs(20) <= 5 * 60 * 1000, true);
  assert.equal(idempotencyLikelyExpired(new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()), true);
});

test('cache freshness, purge isolation, and rejected media retention stay explicit', () => {
  assert.equal(cacheFreshness(new Date(Date.now() - 120_000).toISOString(), 60_000).stale, true);
  assert.equal(pendingBelongsTo({ userId: 'a', companyId: 'c1' }, { userId: 'b', companyId: 'c1' }), false);
  assert.equal(shouldKeepLocalMedia('rejected'), true);
  assert.equal(shouldKeepLocalMedia('confirmed'), false);
  assert.equal(honorsIdempotency('/files'), false);
  assert.equal(isOnlineOnlyKind('expense'), true);
});
