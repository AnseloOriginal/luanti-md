import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-md-games-test-'));
process.env.DASHBOARD_DATA = testData;
const { normalizeRepository, validGameId, validBranch, parseGameConfig, validWorldName, validServerPort } = await import('../src/routes/games.js');
const { authorizeRequest } = await import('../src/permissions.js');

test('game IDs are safe Luanti folder names', () => {
  assert.equal(validGameId('unchie'), true);
  assert.equal(validGameId('my-game_2'), true);
  for (const value of ['../evil', '.hidden', 'Upper', 'a/b', 'a'.repeat(33), 'bad..id']) {
    assert.equal(validGameId(value), false, value);
  }
});

test('GitHub source accepts only canonical public GitHub repository URLs', () => {
  assert.deepEqual(normalizeRepository('https://github.com/AnseloOriginal/UN-CHIE.git'), {
    owner: 'AnseloOriginal', repo: 'UN-CHIE', url: 'https://github.com/AnseloOriginal/UN-CHIE',
  });
  for (const value of ['http://github.com/a/b', 'https://github.com.evil.test/a/b', 'https://example.com/a/b', 'git@github.com:a/b']) {
    assert.throws(() => normalizeRepository(value));
  }
});

test('branches reject traversal and malformed refs', () => {
  assert.equal(validBranch('main'), true);
  assert.equal(validBranch('release/1.0'), true);
  for (const value of ['../main', '/main', 'main/', 'a//b', 'a..b', 'main;id']) assert.equal(validBranch(value), false);
});

test('game.conf accepts Luanti title and legacy name fields', () => {
  assert.equal(parseGameConfig('title = UN & CHIE\ndescription = game\n'), 'UN & CHIE');
  assert.equal(parseGameConfig('name = Legacy Game\ndescription = game\n'), 'Legacy Game');
  assert.equal(parseGameConfig('title = Preferred Title\nname = Legacy Name\n'), 'Preferred Title');
  assert.throws(() => parseGameConfig('description = no title or name\n'));
});

test('GitHub game management endpoints are Owner-only', () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal(authorizeRequest({ role: 'owner', active: true }, method, '/api/games').allowed, true);
    assert.equal(authorizeRequest({ role: 'owner', active: true }, method, '/api/games/unchie/update').allowed, true);
    for (const role of ['admin', 'operator', 'mod_manager', 'viewer']) {
      assert.equal(authorizeRequest({ role, active: true }, method, '/api/games').allowed, false);
      assert.equal(authorizeRequest({ role, active: true }, method, '/api/games/unchie/update').allowed, false);
    }
  }
});

test.after(() => fs.rmSync(testData, { recursive: true, force: true }));

test('world creation validates names and ports', () => {
  assert.equal(validWorldName('Unchie Survival'), true);
  assert.equal(validWorldName('My World 2'), true);
  for (const value of ['', '../escape', 'a/b', ' leading', 'x'.repeat(65), 'bad:name']) assert.equal(validWorldName(value), false, value);
  assert.equal(validServerPort(30000), true);
  assert.equal(validServerPort(1023), false);
  assert.equal(validServerPort(65536), false);
  assert.equal(validServerPort('30000'), false);
});
