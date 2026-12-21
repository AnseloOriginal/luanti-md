import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-tunnel-test-'));
process.env.DASHBOARD_DATA = data;
process.env.DASHBOARD_ADMIN_PASSWORD = 'tunnel-test-password';

const { installFakeCloudflare } = await import('../test-support/fake-cloudflare.js');
const cf = installFakeCloudflare();
const config = await import('../src/config.js');
const { encryptSecret } = await import('../src/secrets.js');
const { newTotpSecret, hotp } = await import('../src/totp.js');
const tunnel = await import('../src/tunnel.js');

// Enrol a user in 2FA and mint a fresh code per sensitive action (each code may be used only once).
const secret = newTotpSecret();
const ciphertext = encryptSecret(secret);
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const key = (() => { let bits = 0, val = 0; const out = []; for (const ch of secret) { val = (val << 5) | ALPHA.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } val &= (1 << bits) - 1; } return Buffer.from(out); })();
const code = () => { config.saveTotpRecord('admin', ciphertext, true, -1); return hotp(key, Math.floor(Date.now() / 30000)); };
const input = (extra = {}) => ({ code: code(), apiToken: 'x'.repeat(40), accountId: cf.A, zoneId: cf.Z, hostname: 'dash.example.com', name: 'luanti-dashboard', ...extra });
const connect = () => cf.st.active.add([...cf.st.tunnels.keys()][0]);

test('sensitive tunnel actions require 2FA', async () => {
  const body = input();            // minting the code enrols the user, so build it first
  config.removeTotpRecord('admin'); // then take 2FA away
  await assert.rejects(() => tunnel.provisionTunnel('admin', body), /two-factor/i);
  assert.equal(cf.st.tunnels.size, 0);
});

test('setup creates the tunnel, route and DNS record; status counts live connections', async () => {
  const result = await tunnel.provisionTunnel('admin', input());
  assert.equal(result.hostname, 'dash.example.com');
  assert.equal(cf.st.dns.length, 1);
  assert.equal(cf.st.dns[0].type, 'CNAME');
  assert.equal(cf.st.dns[0].proxied, true);
  connect();
  // Cloudflare no longer returns `connections` on the tunnel object, so the count must come from /connections.
  const status = await tunnel.tunnelStatus();
  assert.equal(status.status, 'healthy');
  assert.equal(status.connections, 4);
});

test('a failed removal changes nothing, so remote access is not lost half-way', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => (opts.method === 'DELETE' && /cfd_tunnel\/[^/]+$/.test(String(url)))
    ? new Response(JSON.stringify({ success: false, errors: [{ message: 'Cannot delete tunnel with active connections' }] }), { status: 400 })
    : realFetch(url, opts);
  try {
    await assert.rejects(() => tunnel.removeTunnel('admin', code()), /Nothing was changed/);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(cf.st.tunnels.size, 1);
  assert.equal(cf.st.dns.length, 1, 'DNS record must survive a failed removal');
  assert.ok(config.getSetting('tunnel.id'));
});

test('removal clears connections first, then deletes the tunnel, then DNS', async () => {
  cf.st.log.length = 0;
  connect();
  await tunnel.removeTunnel('admin', code());
  const order = cf.st.log.filter((l) => l.startsWith('DELETE')).map((l) => l.split('/').slice(-1)[0].split('?')[0]);
  assert.deepEqual(order.map((x) => (x.startsWith('rec') ? 'dns' : x === 'connections' ? 'connections' : 'tunnel')), ['connections', 'tunnel', 'dns']);
  assert.equal(cf.st.tunnels.size, 0);
  assert.equal(cf.st.dns.length, 0);
  assert.equal(config.getSetting('tunnel.id'), null);
});

test('an existing DNS record is never overwritten, and the half-finished setup can be removed', async () => {
  cf.st.dns.push({ id: 'old', type: 'CNAME', name: 'dash.example.com', content: 'somewhere-else.example.net' });
  await assert.rejects(() => tunnel.provisionTunnel('admin', input()), /DNS record already exists/);
  assert.equal(cf.st.dns.length, 1);
  await tunnel.removeTunnel('admin', code());
  assert.equal(cf.st.tunnels.size, 0);
  assert.equal(config.getSetting('tunnel.id'), null);
});

test.after(() => { fs.rmSync(data, { recursive: true, force: true }); });
