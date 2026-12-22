import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeRequest } from '../src/permissions.js';

test('dashboard update API is Owner-only', () => {
  assert.equal(authorizeRequest({ role: 'owner', active: true }, 'GET', '/api/update').allowed, true);
  assert.equal(authorizeRequest({ role: 'owner', active: true }, 'POST', '/api/update').allowed, true);
  for (const role of ['admin', 'operator', 'mod_manager', 'viewer']) {
    assert.equal(authorizeRequest({ role, active: true }, 'GET', '/api/update').allowed, false);
    assert.equal(authorizeRequest({ role, active: true }, 'POST', '/api/update').allowed, false);
  }
});
