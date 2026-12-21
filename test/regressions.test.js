import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-review-'));
const worldDir = path.join(data, 'worlds', 'survival');
const modsDir = path.join(data, 'mods');
fs.mkdirSync(worldDir, { recursive: true });
fs.mkdirSync(modsDir, { recursive: true });
fs.writeFileSync(path.join(worldDir, 'world.mt'), 'gameid = minetest\n');
fs.writeFileSync(path.join(worldDir, 'map.sqlite'), 'precious');
process.env.DASHBOARD_DATA = data;
process.env.DASHBOARD_ADMIN_PASSWORD = 'review-test-password';

// A ZIP for ContentDB package "TenPlus1/mobs_redo" whose real mod name is "mobs" (as on the real ContentDB).
const zipB64 = spawnSync('python3', ['-c', `
import zipfile, io, base64
b = io.BytesIO()
with zipfile.ZipFile(b, 'w') as z:
    z.writestr('mobs_redo/mod.conf', 'name = mobs\\ndescription = Mob API\\n')
    z.writestr('mobs_redo/init.lua', '-- mobs')
print(base64.b64encode(b.getvalue()).decode())
`], { encoding: 'utf8' }).stdout.trim();

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/dependencies/')) return new Response('{}', { status: 200 });
  if (u.includes('/download/')) return new Response(Buffer.from(zipB64, 'base64'), { status: 200 });
  if (u.includes('/api/packages/TenPlus1/mobs_redo/')) return new Response(JSON.stringify({ author: 'TenPlus1', name: 'mobs_redo', release: 5, provides: ['mobs'] }), { status: 200 });
  return new Response('nf', { status: 404 });
};

const { buildApp } = await import('../src/app.js');
const { hotp } = await import('../src/totp.js');
const { app } = await buildApp({ logger: false });
const H = { 'x-requested-with': 'ldm' };

async function login(extra = {}) {
  return app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { username: 'admin', password: 'review-test-password', ...extra } });
}
const first = await login();
const cookie = first.headers['set-cookie'].split(';')[0];
const auth = { ...H, cookie };
await app.inject({ method: 'POST', url: '/api/servers', headers: auth, payload: { id: 'survival', name: 'Survival', worldDir, modsDir } });

test('file manager refuses to delete the root of the world with a path like "./"', async () => {
  for (const p of ['./', 'a/..', './/']) {
    const res = await app.inject({ method: 'DELETE', url: `/api/servers/survival/files?area=world&path=${encodeURIComponent(p)}`, headers: auth });
    assert.ok(res.statusCode >= 400, `path "${p}" returned ${res.statusCode}`);
    assert.ok(fs.existsSync(path.join(worldDir, 'map.sqlite')), `world was deleted by path "${p}"`);
  }
});

test('the 2FA code prompt does not count as a failed sign-in', async () => {
  // Enrol admin in 2FA.
  const setup = await app.inject({ method: 'POST', url: '/api/2fa/setup', headers: auth, payload: { currentPassword: 'review-test-password' } });
  assert.equal(setup.statusCode, 200, setup.body);
  assert.match(setup.json().qr, /^<svg/, 'setup must return a QR code to scan');
  assert.ok(setup.json().qr.includes('<path') || setup.json().qr.includes('<rect'));
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const key = [];
  for (const ch of setup.json().secret) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { key.push((val >>> (bits - 8)) & 255); bits -= 8; } val &= (1 << bits) - 1; }
  const code = hotp(Buffer.from(key), Math.floor(Date.now() / 30000));
  const enable = await app.inject({ method: 'POST', url: '/api/2fa/enable', headers: auth, payload: { code } });
  assert.equal(enable.statusCode, 200, enable.body);
  // Ten correct-password logins that are only asking for the code prompt must not lock the account out.
  let last;
  for (let i = 0; i < 12; i++) last = await login();
  assert.equal(last.statusCode, 200, `locked out after correct-password prompts: ${last.statusCode} ${last.body}`);
});

test('ContentDB install keeps the mod\'s own name in mod.conf', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/servers/survival/contentdb/install', headers: auth, payload: { author: 'TenPlus1', name: 'mobs_redo', release: 5 } });
  assert.equal(res.statusCode, 200, res.body);
  const folder = res.json().mod;
  const conf = fs.readFileSync(path.join(modsDir, folder, 'mod.conf'), 'utf8');
  assert.match(conf, /^name\s*=\s*mobs\s*$/m, `mod.conf was rewritten: ${JSON.stringify(conf)}`);
});

test('a mod installed under a different package name is still tracked for updates', async () => {
  const list = await app.inject({ method: 'GET', url: '/api/servers/survival/mods', headers: auth });
  assert.equal(list.statusCode, 200, list.body);
  const mod = list.json().mods.find((m) => m.package === 'TenPlus1/mobs_redo');
  assert.ok(mod, 'installed mod is not tracked under its ContentDB package name');
  assert.equal(mod.release, 5);
});

test.after(async () => {
  await app.close();
  globalThis.fetch = originalFetch;
  fs.rmSync(data, { recursive: true, force: true });
});
