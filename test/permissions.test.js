import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeRequest } from '../src/permissions.js';

const account = (role, serverIds = ['world']) => ({ role, active: true, serverIds });

test('viewer is read-only and confined to assigned servers', () => {
  const viewer = account('viewer');
  assert.equal(authorizeRequest(viewer, 'GET', '/api/servers/world/status').allowed, true);
  assert.equal(authorizeRequest(viewer, 'GET', '/api/servers/world/files').allowed, true);
  assert.equal(authorizeRequest(viewer, 'PUT', '/api/servers/world/config').allowed, false);
  assert.equal(authorizeRequest(viewer, 'GET', '/api/servers/world/settings').allowed, false);
  assert.equal(authorizeRequest(viewer, 'GET', '/api/servers/other/status').allowed, false);
  assert.equal(authorizeRequest(viewer, 'GET', '/api/users').allowed, false);
});

test('operator can moderate players and control service but cannot edit files or mods', () => {
  const operator = account('operator');
  assert.equal(authorizeRequest(operator, 'POST', '/api/servers/world/action').allowed, true);
  assert.equal(authorizeRequest(operator, 'POST', '/api/servers/world/players/Steve/kick').allowed, true);
  assert.equal(authorizeRequest(operator, 'POST', '/api/servers/world/say').allowed, true);
  assert.equal(authorizeRequest(operator, 'PUT', '/api/servers/world/files/write').allowed, false);
  assert.equal(authorizeRequest(operator, 'POST', '/api/servers/world/contentdb/install').allowed, false);
  assert.equal(authorizeRequest(operator, 'POST', '/api/servers/world/backups').allowed, false);
});

test('mod manager can manage mods but cannot modify worlds or control the service', () => {
  const manager = account('mod_manager');
  assert.equal(authorizeRequest(manager, 'GET', '/api/servers/world/mods').allowed, true);
  assert.equal(authorizeRequest(manager, 'POST', '/api/servers/world/contentdb/install').allowed, true);
  assert.equal(authorizeRequest(manager, 'DELETE', '/api/servers/world/mods/example').allowed, true);
  assert.equal(authorizeRequest(manager, 'POST', '/api/servers/world/world-import').allowed, false);
  assert.equal(authorizeRequest(manager, 'POST', '/api/servers/world/action').allowed, false);
});

test('administrator cannot manage dashboard accounts or the Cloudflare tunnel', () => {
  const admin = account('admin', ['*']);
  assert.equal(authorizeRequest(admin, 'POST', '/api/servers').allowed, true);
  assert.equal(authorizeRequest(admin, 'GET', '/api/servers/world/settings').allowed, true);
  assert.equal(authorizeRequest(admin, 'GET', '/api/tunnel/status').allowed, true);
  assert.equal(authorizeRequest(admin, 'POST', '/api/tunnel/setup').allowed, false);
  assert.equal(authorizeRequest(admin, 'POST', '/api/users').allowed, false);
});

test('owner has full access and inactive accounts have none', () => {
  assert.equal(authorizeRequest(account('owner'), 'DELETE', '/api/users/helper').allowed, true);
  assert.equal(authorizeRequest(account('owner'), 'DELETE', '/api/tunnel').allowed, true);
  assert.equal(authorizeRequest({ ...account('owner'), active: false }, 'GET', '/api/servers/world/status').allowed, false);
});

test('custom permissions extend role defaults without granting owner-only actions', () => {
  const customViewer = { ...account('viewer'), permissions: ['config.write','mods.manage'] };
  assert.equal(authorizeRequest(customViewer, 'PUT', '/api/servers/world/config').allowed, true);
  assert.equal(authorizeRequest({ ...account('operator'), permissions: ['files.write'] }, 'GET', '/api/servers/world/files').allowed, true);
  assert.equal(authorizeRequest(customViewer, 'POST', '/api/servers/world/contentdb/install').allowed, true);
  assert.equal(authorizeRequest(customViewer, 'PUT', '/api/servers/world/files/write').allowed, false);
  assert.equal(authorizeRequest({ ...customViewer, permissions: ['users.manage','tunnel.manage'] }, 'POST', '/api/users').allowed, false);
  assert.equal(authorizeRequest({ ...customViewer, permissions: ['users.manage','tunnel.manage'] }, 'POST', '/api/tunnel/setup').allowed, false);
});
