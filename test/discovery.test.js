import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverInstallation, parseUnitText } from '../src/discovery.js';

// A run-in-place install like /opt/luanti/luanti: binary, worlds, mods, config and debug.txt side by side,
// plus an unrelated second install that must not leak into the first one's suggestions.
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-discovery-'));
const install = path.join(base, 'opt', 'luanti', 'luanti');
const other = path.join(base, 'srv', 'luanti');
for (const dir of [`${install}/bin`, `${install}/worlds/survival`, `${install}/worlds/creative`, `${install}/mods`, `${other}/worlds/lobby`]) fs.mkdirSync(dir, { recursive: true });
for (const w of [`${install}/worlds/survival`, `${install}/worlds/creative`, `${other}/worlds/lobby`]) fs.writeFileSync(`${w}/world.mt`, 'gameid = devtest\n');
fs.writeFileSync(`${install}/minetest.conf`, 'port = 30000\n');
fs.writeFileSync(`${install}/debug.txt`, '');
fs.writeFileSync(`${other}/luanti.conf`, 'port = 30010\n');

const unit = name => ({ name, ...parseUnitText(`[Service]\nWorkingDirectory=${install}\nExecStart=${install}/bin/luantiserver --world ${install}/worlds/survival --config ${install}/minetest.conf --logfile ${install}/debug.txt --gameid devtest\n`) });

test('parses world, config and log from a unit, including quotes and = forms', () => {
  const u = parseUnitText('[Service]\nExecStart=/usr/games/luantiserver --world "/srv/my world/w" --config=/etc/l.conf --logfile /var/log/l.txt\n');
  assert.deepEqual([u.world, u.config, u.logfile], ['/srv/my world/w', '/etc/l.conf', '/var/log/l.txt']);
});

test('finds config, log and mods next to each world, not just in a fixed list of folders', async () => {
  const d = await discoverInstallation({ roots: [path.join(base, 'opt'), path.join(base, 'srv')], units: [] });
  const by = n => d.worlds.find(w => w.name === n);
  assert.equal(d.worlds.length, 3);
  assert.equal(by('survival').configFile, `${install}/minetest.conf`);
  assert.equal(by('survival').logFile, `${install}/debug.txt`);
  assert.equal(by('survival').modsDir, `${install}/mods`);
  assert.equal(by('lobby').configFile, `${other}/luanti.conf`, 'a world in another install must get its own config');
  assert.equal(by('lobby').modsDir, null);
});

test('matches a systemd unit to its own world only, and never guesses between worlds', async () => {
  const d = await discoverInstallation({ roots: [install], units: [unit('luanti.service')] });
  const by = n => d.worlds.find(w => w.name === n);
  assert.equal(by('survival').unit, 'luanti.service');
  assert.equal(by('creative').unit, null, 'the unit runs survival, so creative must not be offered it');
});

test('values from the unit command line win over files found nearby', async () => {
  const custom = { name: 'luanti.service', ...parseUnitText(`ExecStart=/x/luantiserver --world ${install}/worlds/survival --config /etc/custom.conf --logfile /var/log/custom.txt\n`) };
  const d = await discoverInstallation({ roots: [install], units: [custom] });
  const w = d.worlds.find(x => x.name === 'survival');
  assert.equal(w.configFile, '/etc/custom.conf');
  assert.equal(w.logFile, '/var/log/custom.txt');
});

test.after(() => fs.rmSync(base, { recursive: true, force: true }));
