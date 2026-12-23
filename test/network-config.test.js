import test from 'node:test';
import assert from 'node:assert/strict';
import { updateLocalPortText } from '../src/network-config.js';

test('changes the Luanti local port without touching the Playit public port', () => {
  const original = '# public tunnel port is managed by Playit\nport = 30000\nserver_name = Example\n';
  const result = updateLocalPortText(original, 30015);
  assert.equal(result.changed, true);
  assert.equal(result.currentPort, 30000);
  assert.match(result.content, /^port = 30015$/m);
  assert.match(result.content, /server_name = Example/);
  assert.match(result.content, /public tunnel port is managed by Playit/);
});

test('adds an explicit local port when Luanti is using its default', () => {
  const result = updateLocalPortText('# no port configured\nserver_name = Example\n', 30015);
  assert.equal(result.currentPort, 30000);
  assert.match(result.content, /^port = 30015$/m);
});

test('normalizes duplicate active port settings to one setting', () => {
  const original = 'port = 30000\nserver_name = Example\nport = 30001\n';
  const result = updateLocalPortText(original, 30015);
  assert.equal(result.changed, true);
  assert.equal((result.content.match(/^port\s*=/gm) || []).length, 1);
  assert.match(result.content, /^port = 30015$/m);
});

test('does not rewrite a config already listening on the requested local port', () => {
  const original = 'server_name = Example\nport = 30015\n';
  const result = updateLocalPortText(original, 30015);
  assert.equal(result.changed, false);
  assert.equal(result.content, original);
});

test('rejects invalid local UDP ports', () => {
  for (const port of [0, 65536, 1.5, NaN]) {
    assert.throws(() => updateLocalPortText('', port), /Local UDP port/);
  }
});
