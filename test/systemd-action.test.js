import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceActionInvocation } from '../src/systemd.js';

test('system service actions always use non-interactive sudo and the absolute systemctl path', () => {
  const server = { unit:'luanti.service', systemd:'system', sudo:false };
  assert.deepEqual(serviceActionInvocation(server, 'stop'), {
    command:'sudo',
    args:['-n','/usr/bin/systemctl','stop','luanti.service'],
  });
  assert.deepEqual(serviceActionInvocation({ ...server, sudo:true }, 'restart'), {
    command:'sudo',
    args:['-n','/usr/bin/systemctl','restart','luanti.service'],
  });
});

test('user service actions use systemctl --user without sudo', () => {
  assert.deepEqual(serviceActionInvocation({ unit:'luanti-user.service', systemd:'user', sudo:true }, 'restart'), {
    command:'systemctl',
    args:['--user','restart','luanti-user.service'],
  });
});

test('generated per-world services use the validated dashboard service-control helper', () => {
  assert.deepEqual(serviceActionInvocation({
    id: 'gggg',
    unit: 'luanti-gggg.service',
    systemd: 'system',
    worldDir: '/opt/luanti/luanti/worlds/gggg',
  }, 'start'), {
    command: 'sudo',
    args: ['-n', '/usr/local/sbin/luanti-dashboard-service-control', 'start', 'gggg'],
  });
});

test('legacy luanti.service continues using its explicit systemctl sudo rule', () => {
  assert.deepEqual(serviceActionInvocation({
    id: 'sbz',
    unit: 'luanti.service',
    systemd: 'system',
    worldDir: '/opt/luanti/luanti/worlds/sbz',
  }, 'stop'), {
    command: 'sudo',
    args: ['-n', '/usr/bin/systemctl', 'stop', 'luanti.service'],
  });
});
