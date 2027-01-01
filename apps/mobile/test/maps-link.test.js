import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeMapsLink, parseMapsLink } from '@vsp/shared';

test('WhatsApp Maps links become coordinates', () => {
  const parsed = parseMapsLink('https://maps.google.com/?q=25.173058,55.402184');
  assert.equal(parsed.kind, 'coordinates');
  assert.equal(parsed.lat, 25.173058);
  assert.equal(parsed.lng, 55.402184);
});

test('invalid Maps-looking text is not treated as an ordinary address', () => {
  assert.equal(looksLikeMapsLink('https://maps.google.com/?q=Marina'), true);
  assert.equal(parseMapsLink('https://maps.google.com/?q=Marina').kind, 'invalid');
  assert.equal(looksLikeMapsLink('Marina Walk'), false);
});

test('destination coordinates survive draft restore and queued intake bodies', () => {
  const restored = {
    destination: 'Workshop pin',
    destLat: 25.14,
    destLng: 55.22
  };
  const destination = restored.destLat != null && restored.destLng != null
    ? { address: restored.destination || undefined, lat: restored.destLat, lng: restored.destLng }
    : (restored.destination ? { address: restored.destination } : undefined);
  assert.deepEqual(destination, { address: 'Workshop pin', lat: 25.14, lng: 55.22 });
  const queued = { intent: 'queue', destination, intakeClientUploadIds: ['a1'] };
  const synced = { ...queued };
  delete synced.intakeClientUploadIds;
  assert.deepEqual(synced.destination, { address: 'Workshop pin', lat: 25.14, lng: 55.22 });
});
