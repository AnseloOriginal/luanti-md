import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRepository, validGameId, validBranch, parseGameConfig } from '../src/routes/games.js';
import { authorizeRequest } from '../src/permissions.js';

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

test('game.conf must provide a game name', () => {
  assert.equal(parseGameConfig('name = UN & CHIE\ndescription = game\n'), 'UN & CHIE');
  assert.throws(() => parseGameConfig('description = no name\n'));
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
