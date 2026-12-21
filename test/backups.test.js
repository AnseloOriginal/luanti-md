import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'luanti-backup-test-'));
process.env.DASHBOARD_DATA = data;
process.env.DASHBOARD_ADMIN_PASSWORD = 'backup-test-password';

const worldDir = path.join(data, 'worlds', 'survival');
fs.mkdirSync(worldDir, { recursive: true });
fs.writeFileSync(path.join(worldDir, 'world.mt'), 'gameid = minetest\nbackend = sqlite3\n');
fs.writeFileSync(path.join(worldDir, 'ipban.txt'), '10.0.0.9|badguy\n');

// A real map database with one committed row, plus a second connection holding an uncommitted write.
const dbPath = path.join(worldDir, 'map.sqlite');
const writer = new DatabaseSync(dbPath);
writer.exec('CREATE TABLE blocks (pos INTEGER PRIMARY KEY, data TEXT)');
writer.exec("INSERT INTO blocks VALUES (1, 'committed')");

const config = await import('../src/config.js');
const backups = await import('../src/backups.js');
const server = config.saveServer({ id: 'survival', name: 'Survival', worldDir });
const sleep = ms => new Promise(r => setTimeout(r, ms));

function extract(archive) {
  const out = fs.mkdtempSync(path.join(data, 'extract-'));
  execFileSync('tar', ['--extract', '--gzip', '--file', archive, '--directory', out]);
  return path.join(out, 'survival');
}

test('a backup of a server that may be running contains a consistent database snapshot', async () => {
  writer.exec('BEGIN');
  writer.exec("INSERT INTO blocks VALUES (2, 'half-written')"); // uncommitted: must not appear in the backup
  try {
    const result = await backups.createBackup(server, { reason: 'manual' });
    const restored = extract(await backups.backupPath('survival', result.name));
    const copy = new DatabaseSync(path.join(restored, 'map.sqlite'), { readOnly: true });
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(copy.prepare('SELECT pos, data FROM blocks ORDER BY pos').all().map(r => ({ ...r })), [{ pos: 1, data: 'committed' }]);
    copy.close();
    // Everything else in the world is still archived, and databases are not duplicated.
    assert.equal(fs.readFileSync(path.join(restored, 'ipban.txt'), 'utf8'), '10.0.0.9|badguy\n');
    const members = execFileSync('tar', ['--list', '--gzip', '--file', await backups.backupPath('survival', result.name)], { encoding: 'utf8' });
    assert.equal(members.split('\n').filter(m => m.endsWith('map.sqlite')).length, 1);
  } finally { writer.exec('ROLLBACK'); }
});

test('retention only deletes automatic backups; manual and pre-restore backups are kept', async () => {
  const manual = await backups.createBackup(server, { reason: 'manual' });
  await sleep(15);
  const names = [];
  for (let i = 0; i < 4; i++) {
    names.push((await backups.createBackup(server, { reason: 'scheduled', retention: 2 })).name);
    await sleep(15);
  }
  const list = await backups.listBackups('survival');
  const automatic = list.filter(b => !b.protected).map(b => b.name).sort();
  assert.deepEqual(automatic, names.slice(-2).sort(), 'only the 2 newest automatic backups remain');
  assert.ok(list.some(b => b.name === manual.name && b.protected), 'the manual backup survived retention');
  assert.ok(list.filter(b => b.protected).length >= 2, 'earlier manual backup is also still there');
});

test('restoring keeps older backups and the safety backup is protected', async () => {
  const before = await backups.listBackups('survival');
  const target = before.find(b => b.protected);
  const result = await backups.restoreBackup(server, target.name);
  const after = await backups.listBackups('survival');
  for (const b of before) assert.ok(after.some(a => a.name === b.name), `${b.name} disappeared during restore`);
  assert.ok(after.find(a => a.name === result.safetyBackup).protected);
});

test('deleting a backup also removes its keep marker', async () => {
  const [item] = (await backups.listBackups('survival')).filter(b => b.protected);
  await backups.deleteBackup('survival', item.name);
  assert.equal(fs.existsSync(path.join(data, 'backups', 'survival', `${item.name}.keep`)), false);
});

test.after(() => { writer.close(); fs.rmSync(data, { recursive: true, force: true }); });
