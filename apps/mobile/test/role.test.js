import test from 'node:test';
import assert from 'node:assert/strict';
import { identityKind, isOwnerIdentity } from '../src/role.js';

test('owner identity requires isOwnerRole and is never inferred from finance permissions', () => {
  assert.equal(isOwnerIdentity({ isOwnerRole: true, permissions: [], surfaces: ['operations'] }), true);
  assert.equal(isOwnerIdentity({
    permissions: ['settings.manage', 'finance.reports.view'],
    capabilities: { manageSettings: true },
    surfaces: ['operations']
  }), false);
  assert.equal(identityKind({
    permissions: ['settings.manage', 'finance.reports.view'],
    surfaces: ['operations'],
    hasDriverProfile: false
  }), 'manager');
});

test('driver identity uses hasDriverProfile', () => {
  assert.equal(identityKind({ surfaces: ['driver'], hasDriverProfile: true }), 'driver');
});
