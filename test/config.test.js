import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-md-test-'));
process.env.DASHBOARD_DATA = data;
const config = await import('../src/config.js');

test('server records are stored in SQLite and can be updated/removed', () => {
  assert.deepEqual(config.getServers(), []);
  const input = { id:'test-world', name:'Test World', worldDir:'/srv/luanti/worlds/test', modsDir:'/opt/luanti/luanti/mods', unit:'luanti-test.service', systemd:'system', configFile:'/srv/luanti/test.conf', logFile:'/srv/luanti/debug.txt' };
  config.saveServer(input);
  assert.equal(config.getServer('test-world').name, 'Test World'); 
  assert.equal(config.getServer('test-world').modsDir, '/opt/luanti/luanti/mods');
  config.saveServer({ ...input, name:'Renamed' });
  assert.equal(config.getServers().length, 1);
  assert.equal(config.getServer('test-world').name, 'Renamed');
  assert.equal(config.removeServer('test-world'), true);
  assert.equal(config.getServer('test-world'), null);
});

test('server validation rejects unsafe ids and relative world paths', () => {
  assert.throws(() => config.saveServer({ id:'../oops', worldDir:'/srv/world' }), /ID/);
  assert.throws(() => config.saveServer({ id:'ok', worldDir:'relative/world' }), /absolute path/);
  assert.throws(() => config.saveServer({ id:'root', worldDir:'/' }), /filesystem root/);
});

test('administrator credentials are stored in SQLite and password policy is enforced', async () => {
  const auth = await import('../src/auth.js');
  assert.notEqual(auth.ensureAdmin(), null);
  const user = config.getUserRecord('admin');
  assert.ok(user.passwordHash.startsWith("scrypt$"));
  assert.equal(auth.ensureAdmin(), null);
  assert.throws(() => auth.setPassword('admin', 'short'), /10 characters/);
  auth.setPassword('admin', 'a-strong-test-password');
  assert.ok(config.getUserRecord('admin').passwordHash.startsWith("scrypt$"));
});

test.after(() => fs.rmSync(data, { recursive:true, force:true }));

test('TOTP implementation matches the RFC HOTP test vectors', async () => {
  const { hotp } = await import('../src/totp.js');
  const key = Buffer.from('12345678901234567890');
  assert.equal(hotp(key, 0), '755224');
  assert.equal(hotp(key, 1), '287082');
  assert.equal(hotp(key, 2), '359152');
});
test('encrypted secrets round-trip and reject tampering', async () => {
  const { encryptSecret, decryptSecret } = await import('../src/secrets.js');
  const encrypted = encryptSecret('sensitive-test-value');
  assert.notEqual(encrypted, 'sensitive-test-value');
  assert.equal(decryptSecret(encrypted), 'sensitive-test-value');
  assert.throws(() => decryptSecret((encrypted[3] === '0' ? encrypted.slice(0, 3) + '1' : encrypted.slice(0, 3) + '0') + encrypted.slice(4)));
});
