import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationUrl, placeCoordinates } from '../src/maps.js';

test('navigation prefers coordinates when they are valid', () => {
  assert.deepEqual(placeCoordinates({ coordinates: [55.27, 25.2] }), { lat: 25.2, lng: 55.27 });
  assert.equal(navigationUrl({ address: 'Ignored street', coordinates: [55.27, 25.2] }, 'android'), 'geo:25.2,55.27?q=25.2,55.27');
});

test('navigation falls back to the address when coordinates are missing', () => {
  assert.equal(navigationUrl({ address: 'Audit pickup street' }, 'android'), 'geo:0,0?q=Audit%20pickup%20street');
});

test('missing location produces no navigation URL', () => {
  assert.equal(navigationUrl({ address: '   ' }, 'android'), null);
  assert.equal(navigationUrl(null, 'android'), null);
});
