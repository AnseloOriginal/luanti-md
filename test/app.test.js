import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-md-app-test-'));
const worldDir = path.join(data, 'worlds', 'survival');
fs.mkdirSync(worldDir, { recursive:true });
fs.writeFileSync(path.join(worldDir, 'world.mt'), 'gameid = minetest\n');
const configFile = path.join(worldDir, 'minetest.conf');
fs.writeFileSync(configFile, 'port = 30000\nserver_announce = false\n');
process.env.DASHBOARD_DATA = data;
process.env.DASHBOARD_ADMIN_PASSWORD = 'integration-test-password';

const { buildApp } = await import('../src/app.js');
const { app } = await buildApp({ logger:false });

test('application boots, serves the UI, authenticates and protects management routes', async () => {
  const page = await app.inject({ method:'GET', url:'/' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.equal((await app.inject({ method:'GET', url:'/api/servers' })).statusCode, 401);

  const login = await app.inject({
    method:'POST', url:'/api/login',
    headers:{ 'x-requested-with':'ldm' },
    payload:{ username:'admin', password:'integration-test-password' },
  });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'].split(';')[0];
  const session = await app.inject({ method:'GET', url:'/api/session', headers:{ cookie } });
  assert.deepEqual(session.json(), { user:'admin', role:'owner', permissions:['*'], totp:false });

  const denied = await app.inject({
    method:'POST', url:'/api/servers',
    headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ id:'survival' },
  });
  assert.equal(denied.statusCode, 400, denied.body);
  assert.match(denied.json().error, /filesystem root|absolute path|world/i);

  const added = await app.inject({
    method:'POST', url:'/api/servers',
    headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ id:'survival', name:'Survival', worldDir, configFile, systemd:'system', sudo:false },
  });
  assert.equal(added.statusCode, 200, added.body);
  assert.equal(added.json().server.id, 'survival');
  const networkBefore = await app.inject({ method:'GET', url:'/api/servers/survival/network', headers:{ cookie } });
  assert.equal(networkBefore.statusCode, 200, networkBefore.body);
  assert.equal(networkBefore.json().localPort, 30000);
  const networkSaved = await app.inject({
    method:'PUT', url:'/api/servers/survival/network', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ localPort:30001, tunnelName:'Survival', publicHostname:'survival.example.com', publicIp:'203.0.113.10',
      publicPort:30001, tunnelConfigured:true, announce:true, announceSendPlayers:false, serverUrl:'https://example.com' },
  });
  assert.equal(networkSaved.statusCode, 200, networkSaved.body);
  assert.equal(networkSaved.json().restartRequired, true);
  const poolBefore = await app.inject({ method:'GET', url:'/api/networking', headers:{ cookie } });
  assert.equal(poolBefore.statusCode, 200, poolBefore.body);
  assert.equal(poolBefore.json().tunnels.length, 4);
  const poolSaved = await app.inject({
    method:'PUT', url:'/api/networking', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ tunnels:[
      { slot:1, name:'Survival', publicHostname:'survival.example.com', publicIp:'203.0.113.10', publicPort:30001, localPort:30001, configured:true, serverId:'survival' },
      { slot:2, configured:false, serverId:null },
      { slot:3, configured:false, serverId:null },
      { slot:4, configured:false, serverId:null },
    ] },
  });
  assert.equal(poolSaved.statusCode, 200, poolSaved.body);
  assert.equal(poolSaved.json().tunnels[0].serverId, 'survival');
  const assignedNetwork = await app.inject({ method:'GET', url:'/api/servers/survival/network', headers:{ cookie } });
  assert.equal(assignedNetwork.json().endpoint, 'survival.example.com:30001');
  const duplicateAssignment = await app.inject({
    method:'PUT', url:'/api/networking', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ tunnels:[
      { slot:1, name:'Survival', publicHostname:'survival.example.com', publicPort:30001, localPort:30001, configured:true, serverId:'survival' },
      { slot:2, name:'Duplicate', publicHostname:'duplicate.example.com', publicPort:30002, localPort:30002, configured:true, serverId:'survival' },
      { slot:3, configured:false }, { slot:4, configured:false },
    ] },
  });
  assert.equal(duplicateAssignment.statusCode, 409);
  const networkConfig = fs.readFileSync(configFile, 'utf8');
  assert.match(networkConfig, /^port = 30001$/m);
  assert.match(networkConfig, /^server_announce = true$/m);
  assert.match(networkConfig, /^server_announce_send_players = false$/m);
  assert.match(networkConfig, /^server_address = survival.example.com$/m);
  const mismatchedAnnounce = await app.inject({
    method:'PUT', url:'/api/servers/survival/network', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ localPort:30001, tunnelName:'Survival', publicHostname:'survival.example.com', publicPort:40000,
      tunnelConfigured:true, announce:true, announceSendPlayers:false },
  });
  assert.equal(mismatchedAnnounce.statusCode, 400);


  const list = await app.inject({ method:'GET', url:'/api/servers', headers:{ cookie } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().servers[0].id, 'survival');

  const createdUser = await app.inject({
    method:'POST', url:'/api/users', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ username:'helper', password:'helper-password-123', role:'viewer', serverIds:['survival'] },
  });
  assert.equal(createdUser.statusCode, 200, createdUser.body);
  assert.equal(createdUser.json().user.role, 'viewer');
  const helperLogin = await app.inject({
    method:'POST', url:'/api/login', headers:{ 'x-requested-with':'ldm' },
    payload:{ username:'helper', password:'helper-password-123' },
  });
  assert.equal(helperLogin.statusCode, 200);
  const helperCookie = helperLogin.headers['set-cookie'].split(';')[0];
  assert.equal((await app.inject({ method:'GET', url:'/api/servers/survival/status', headers:{ cookie:helperCookie } })).statusCode, 200);
  assert.equal((await app.inject({ method:'GET', url:'/api/servers/survival/network', headers:{ cookie:helperCookie } })).statusCode, 200);
  assert.equal((await app.inject({
    method:'PUT', url:'/api/servers/survival/network', headers:{ cookie:helperCookie, 'x-requested-with':'ldm' },
    payload:{ localPort:30001 },
  })).statusCode, 403);

  assert.equal((await app.inject({ method:'GET', url:'/api/servers/survival/settings', headers:{ cookie:helperCookie } })).statusCode, 403);
  assert.equal((await app.inject({ method:'GET', url:'/api/servers/out-of-scope/status', headers:{ cookie:helperCookie } })).statusCode, 403);
  const helperServers = await app.inject({ method:'GET', url:'/api/servers', headers:{ cookie:helperCookie } });
  assert.deepEqual(helperServers.json().servers.map(server => server.id), ['survival']);

  const scopedAdminCreated = await app.inject({
    method:'POST', url:'/api/users', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ username:'scopedadmin', password:'scoped-admin-password-123', role:'admin', serverIds:['survival'] },
  });
  assert.equal(scopedAdminCreated.statusCode, 200, scopedAdminCreated.body);
  const scopedAdminLogin = await app.inject({
    method:'POST', url:'/api/login', headers:{ 'x-requested-with':'ldm' },
    payload:{ username:'scopedadmin', password:'scoped-admin-password-123' },
  });
  assert.equal(scopedAdminLogin.statusCode, 200);
  const scopedAdminCookie = scopedAdminLogin.headers['set-cookie'].split(';')[0];
  assert.equal((await app.inject({ method:'GET', url:'/api/networking', headers:{ cookie:scopedAdminCookie } })).statusCode, 200);
  assert.equal((await app.inject({
    method:'PUT', url:'/api/networking', headers:{ cookie:scopedAdminCookie, 'x-requested-with':'ldm' },
    payload:{ tunnels:[] },
  })).statusCode, 403);
  const scopedUpdate = await app.inject({
    method:'POST', url:'/api/servers', headers:{ cookie:scopedAdminCookie, 'x-requested-with':'ldm' },
    payload:{ id:'survival', name:'Survival Updated', worldDir, systemd:'system', sudo:false },
  });
  assert.equal(scopedUpdate.statusCode, 200, scopedUpdate.body);
  const outOfScopeUpdate = await app.inject({
    method:'POST', url:'/api/servers', headers:{ cookie:scopedAdminCookie, 'x-requested-with':'ldm' },
    payload:{ id:'other-server', name:'Other', worldDir, systemd:'system', sudo:false },
  });
  assert.equal(outOfScopeUpdate.statusCode, 403);

  assert.equal((await app.inject({ method:'POST', url:'/api/servers', headers:{ cookie:helperCookie, 'x-requested-with':'ldm' }, payload:{} })).statusCode, 403);
  assert.equal((await app.inject({ method:'GET', url:'/api/tunnel/status', headers:{ cookie:helperCookie } })).statusCode, 403);
  const disabled = await app.inject({
    method:'PUT', url:'/api/users/helper', headers:{ cookie, 'x-requested-with':'ldm' },
    payload:{ active:false },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal((await app.inject({ method:'GET', url:'/api/servers', headers:{ cookie:helperCookie } })).statusCode, 401);

  const traversal = await app.inject({ method:'GET', url:'/api/servers/survival/files?area=world&path=..%2F..', headers:{ cookie } });
  assert.ok(traversal.statusCode >= 400 && traversal.statusCode < 500);

  const created = await app.inject({ method:'POST', url:'/api/servers/survival/backups', headers:{ cookie, 'x-requested-with':'ldm' }, payload:{} });
  assert.equal(created.statusCode, 200, created.body);
  const backupName = created.json().backup.name;
  assert.ok(backupName.endsWith('.tar.gz'));
  fs.writeFileSync(path.join(worldDir, 'important.txt'), 'before restore');

  const backupList = await app.inject({ method:'GET', url:'/api/servers/survival/backups', headers:{ cookie } });
  assert.equal(backupList.statusCode, 200);
  assert.equal(backupList.json().backups.length, 1);

  const restored = await app.inject({ method:'POST', url:`/api/servers/survival/backups/${encodeURIComponent(backupName)}/restore`, headers:{ cookie, 'x-requested-with':'ldm' }, payload:{} });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(fs.existsSync(path.join(worldDir, 'important.txt')), false);
  assert.equal(fs.existsSync(path.join(worldDir, 'world.mt')), true);
  assert.ok(restored.json().safetyBackup);

  const schedule = await app.inject({ method:'PUT', url:'/api/servers/survival/backups/policy', headers:{ cookie, 'x-requested-with':'ldm' }, payload:{ enabled:true, intervalHours:12, retention:5 } });
  assert.equal(schedule.statusCode, 200, schedule.body);
  assert.equal(schedule.json().policy.intervalHours, 12);
  assert.equal(schedule.json().policy.retention, 5);

});

test.after(async () => {
  await app.close();
  fs.rmSync(data, { recursive:true, force:true, maxRetries:10, retryDelay:50 });
});
