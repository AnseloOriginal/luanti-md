import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-contentdb-test-'));
const worldDir = path.join(data, 'worlds', 'survival');
const modsDir = path.join(data, 'mods');
const demoDir = path.join(modsDir, 'demo');
fs.mkdirSync(worldDir, { recursive: true });
fs.mkdirSync(demoDir, { recursive: true });
fs.writeFileSync(path.join(worldDir, 'world.mt'), 'gameid = minetest\n');
fs.writeFileSync(path.join(demoDir, 'mod.conf'), [
  'name = demo',
  'title = Demo',
  'author = TestAuthor',
  'release = 10',
  '',
].join('\n'));

process.env.DASHBOARD_DATA = data;
process.env.DASHBOARD_ADMIN_PASSWORD = 'contentdb-integration-password';

const originalFetch = globalThis.fetch;
globalThis.fetch = async url => {
  const value = String(url);
  if (value.includes('/api/packages/TestAuthor/demo/')) {
    return new Response(JSON.stringify({ author: 'TestAuthor', name: 'demo', release: 11, provides: [] }), { status: 200 });
  }
  if (value.includes('/dependencies/')) {
    return new Response(JSON.stringify({
      'TestAuthor/demo': [{ name: 'missing-lib', is_optional: false, packages: [] }],
    }), { status: 200 });
  }
  return new Response('not found', { status: 404 });
};

const { buildApp } = await import('../src/app.js');
const { app } = await buildApp({ logger: false });

test('ContentDB tracks releases, blocks removal of required mods and preserves removed mods', async () => {
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'x-requested-with': 'ldm' },
    payload: { username: 'admin', password: 'contentdb-integration-password' },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = login.headers['set-cookie'].split(';')[0];
  const headers = { cookie, 'x-requested-with': 'ldm' };

  const added = await app.inject({
    method: 'POST',
    url: '/api/servers',
    headers,
    payload: { id: 'survival', name: 'Survival', worldDir, modsDir },
  });
  assert.equal(added.statusCode, 200, added.body);

  const list = await app.inject({ method: 'GET', url: '/api/servers/survival/mods', headers });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().mods[0].tracked, true);
  assert.equal(list.json().mods[0].release, 10);
  assert.equal(list.json().mods[0].updateRelease, 11);

  const unresolved = await app.inject({
    method: 'POST',
    url: '/api/servers/survival/contentdb/install',
    headers,
    payload: { author: 'TestAuthor', name: 'demo', release: 10 },
  });
  assert.equal(unresolved.statusCode, 400, unresolved.body);
  assert.match(unresolved.json().error, /No ContentDB package provides required dependency/);

  const dependentDir = path.join(modsDir, 'dependent');
  fs.mkdirSync(dependentDir);
  fs.writeFileSync(path.join(dependentDir, 'mod.conf'), 'name = dependent\ndepends = demo\n');

  const blocked = await app.inject({
    method: 'DELETE',
    url: '/api/servers/survival/mods/demo',
    headers,
  });
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.deepEqual(blocked.json().dependents, ['dependent']);

  fs.rmSync(dependentDir, { recursive: true, force: true });
  const removed = await app.inject({
    method: 'DELETE',
    url: '/api/servers/survival/mods/demo',
    headers,
  });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(removed.json().recoverable, true);
  assert.equal(fs.existsSync(demoDir), false);
  assert.equal(fs.readdirSync(path.join(modsDir, '.luanti-md-removed')).length, 1);
});

test.after(async () => {
  await app.close();
  globalThis.fetch = originalFetch;
  fs.rmSync(data, { recursive: true, force: true });
});
