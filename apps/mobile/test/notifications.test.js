const test = require('node:test');
const assert = require('node:assert/strict');
const { mobilePath } = require('@vsp/shared');

function readPushData(value) {
  if (!value || typeof value !== 'object') return {};
  const nested = typeof value.body === 'string' ? JSON.parse(value.body) : value.body && typeof value.body === 'object' ? value.body : null;
  return nested || value;
}

test('offer destinations open the offer screen, and unknown destinations stay in the inbox', () => {
  assert.equal(mobilePath({ kind: 'offer', id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }), '/offer/aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(mobilePath({ kind: 'inbox' }), null);
  assert.equal(mobilePath({ kind: 'not-a-kind', id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }), null);
});

test('Expo Android payloads are read from the nested body', () => {
  const data = readPushData({ body: JSON.stringify({ v: 1, kind: 'offer', action: 'ring', assignmentId: 'abc' }) });
  assert.equal(data.kind, 'offer');
  assert.equal(data.assignmentId, 'abc');
});
