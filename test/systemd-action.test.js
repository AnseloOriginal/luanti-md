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
