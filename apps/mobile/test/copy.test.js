import test from 'node:test';
import assert from 'node:assert/strict';
import { assignmentCopy, assignmentStateCopy, landingSurface } from '../src/copy.js';

test('offer sent copy never claims acceptance', () => {
  const text = assignmentCopy('offer_sent', 'Sami Driver');
  assert.match(text, /Waiting for acceptance/);
  assert.doesNotMatch(text, /accepted/i);
});

test('dual users land on operations', () => {
  assert.equal(landingSurface(['operations', 'driver'], 'operations'), 'operations');
  assert.equal(landingSurface(['driver'], 'driver'), 'driver');
});

test('assigned status is waiting for acceptance', () => {
  assert.equal(assignmentStateCopy('assigned', 'offered'), 'Waiting for driver acceptance');
});

test('offline create copy does not claim the service exists', () => {
  assert.match(assignmentCopy('queued_offline'), /not confirmed/);
  assert.match(assignmentCopy('local_draft'), /this device/);
});
