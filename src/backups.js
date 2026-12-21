import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { DATA_DIR, getSetting, setSetting, getServer, getServers } from './config.js';
import { serviceStatus } from './systemd.js';

const exec = promisify(execFile);
const running = new Set();
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024 * 1024;
const KEY = id => `backup-policy:${id}`;

export function getBackupPolicy(id) {
  let policy;
  try { policy = JSON.parse(getSetting(KEY(id)) || '{}'); } catch { policy = {}; }
  return {
    enabled: Boolean(policy.enabled),
    intervalHours: Math.min(720, Math.max(1, Number(policy.intervalHours) || 24)),
    retention: Math.min(100, Math.max(1, Number(policy.retention) || 7)),
    lastRun: policy.lastRun || null,
    lastError: policy.lastError || null,
  };
}
export function saveBackupPolicy(id, input) {
  const intervalHours = Number(input.intervalHours);
  const retention = Number(input.retention);
  if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 720) throw new Error('Backup interval must be between 1 and 720 hours');
  if (!Number.isInteger(retention) || retention < 1 || retention > 100) throw new Error('Retention must be between 1 and 100 backups');
  const old = getBackupPolicy(id);
  const policy = { enabled: Boolean(input.enabled), intervalHours, retention, lastRun: old.lastRun, lastError: null };
  setSetting(KEY(id), JSON.stringify(policy));
  return policy;
}

function backupDir(id) { return path.join(DATA_DIR, 'backups', id); }
function backupName(id) { return `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0,8)}.tar.gz`; }
function isSafeId(id) { return /^[a-z0-9][a-z0-9-]{0,31}$/.test(id); }
function runTar(args, timeout = 30 * 60 * 1000) { return exec('tar', args, { timeout, maxBuffer: 8 * 1024 * 1024 }); }

async function rejectSymlinks(root, current = root) {
  const entries = await fs.readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Backup stopped: symbolic link found at ${path.relative(root, target)}. Remove or replace it before backing up.`);
    if (entry.isDirectory()) await rejectSymlinks(root, target);
    else if (!entry.isFile()) throw new Error(`Backup stopped: unsupported filesystem entry at ${path.relative(root, target)}.`);
  }
}

// Manual backups and the safety backup taken before a restore carry a ".keep" marker and are never
// pruned. Retention only trims automatic (scheduled) backups, so a restore cannot silently delete history.
const keepMarker = file => `${file}.keep`;

async function prune(id, retention) {
  const dir = backupDir(id);
  const all = await fs.readdir(dir);
  const kept = new Set(all.filter(n => n.endsWith('.keep')).map(n => n.slice(0, -'.keep'.length)));
  const names = all.filter(n => n.endsWith('.tar.gz') && !kept.has(n)).sort();
  for (const name of names.slice(0, Math.max(0, names.length - retention))) await fs.rm(path.join(dir, name), { force: true });
}

// Copying a SQLite file while Luanti is writing to it can produce a corrupt copy of the map. Unless the
// server is confirmed stopped, take a consistent snapshot of each database through SQLite's backup API
// and archive the snapshots in place of the live files.
async function writeArchive(world, destination, live) {
  const parent = path.dirname(world);
  const base = path.basename(world);
  const databases = live
    ? (await fs.readdir(world, { withFileTypes: true })).filter(e => e.isFile() && e.name.endsWith('.sqlite')).map(e => e.name)
    : [];
  if (!databases.length) {
    await runTar(['--create', '--gzip', '--file', destination, '--directory', parent, base]);
    return;
  }
  const work = await fs.mkdtemp(path.join(DATA_DIR, 'backup-tmp-'));
  try {
    const snapshots = path.join(work, base);
    await fs.mkdir(snapshots);
    const { DatabaseSync, backup } = await import('node:sqlite');
    for (const name of databases) {
      const db = new DatabaseSync(path.join(world, name), { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout = 15000');
        await backup(db, path.join(snapshots, name));
      } catch (error) {
        throw new Error(`could not take a consistent copy of ${name}: ${error.message}`);
      } finally { db.close(); }
    }
    const tarFile = path.join(work, 'world.tar');
    const skip = databases.flatMap(n => ['', '-journal', '-wal', '-shm'].map(suffix => `--exclude=${base}/${n}${suffix}`));
    await runTar(['--create', '--file', tarFile, '--directory', parent, '--no-wildcards', '--anchored', ...skip, base]);
    await runTar(['--append', '--file', tarFile, '--directory', work, base]);
    await pipeline(createReadStream(tarFile), createGzip(), createWriteStream(destination, { mode: 0o600 }));
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}

export async function createBackup(server, { reason = 'manual', retention, alreadyLocked = false } = {}) {
  if (!server || !isSafeId(server.id)) throw new Error('Unknown server');
  if (running.has(server.id) && !alreadyLocked) throw new Error('A backup or restore is already running for this server');
  if (!alreadyLocked) running.add(server.id);
  try {
    const world = await fs.realpath(server.worldDir);
    const st = await fs.stat(world);
    if (!st.isDirectory() || world === path.parse(world).root) throw new Error('World directory is not a safe directory');
    await fs.access(path.join(world, 'world.mt'));
    await rejectSymlinks(world);
    const dir = backupDir(server.id);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const filename = backupName(server.id);
    const destination = path.join(dir, filename);
    try {
      const service = await serviceStatus(server);
      await writeArchive(world, destination, !['inactive', 'failed'].includes(service.state));
      const info = await fs.stat(destination);
      if (!info.size) throw new Error('Backup archive is empty');
      const automatic = reason === 'scheduled';
      if (!automatic) await fs.writeFile(keepMarker(destination), '', { mode: 0o600 });
      if (automatic) await prune(server.id, retention ?? getBackupPolicy(server.id).retention);
      return { id: filename, name: filename, size: info.size, createdAt: info.mtime.toISOString(), reason, protected: !automatic };
    } catch (error) {
      await fs.rm(destination, { force: true });
      await fs.rm(keepMarker(destination), { force: true });
      throw new Error(`Backup failed: ${error.stderr?.trim() || error.message}`);
    }
  } finally { if (!alreadyLocked) running.delete(server.id); }
}

export async function listBackups(id) {
  if (!isSafeId(id)) throw new Error('Invalid server ID');
  const dir = backupDir(id);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const all = await fs.readdir(dir);
  const kept = new Set(all.filter(n => n.endsWith('.keep')).map(n => n.slice(0, -'.keep'.length)));
  const names = all.filter(n => n.endsWith('.tar.gz') && !n.includes('/') && !n.includes('..'));
  const items = await Promise.all(names.map(async name => {
    const st = await fs.lstat(path.join(dir, name));
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return { id: name, name, size: st.size, createdAt: st.mtime.toISOString(), protected: kept.has(name) };
  }));
  return items.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

export async function backupPath(id, name) {
  if (!isSafeId(id) || typeof name !== 'string' || !/^[a-z0-9-]+-[0-9TZ-]+-[a-f0-9]{8}\.tar\.gz$/.test(name)) throw new Error('Invalid backup identifier');
  const dir = await fs.realpath(backupDir(id));
  const file = path.resolve(dir, name);
  if (path.dirname(file) !== dir) throw new Error('Invalid backup path');
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ARCHIVE_BYTES) throw new Error('Backup archive is invalid or exceeds the 20 GB restore limit');
  return file;
}

export async function deleteBackup(id, name) {
  const file = await backupPath(id, name);
  await fs.rm(file);
  await fs.rm(keepMarker(file), { force: true });
}

export async function restoreBackup(server, name) {
  if (!server || !isSafeId(server.id)) throw new Error('Unknown server');
  if (running.has(server.id)) throw new Error('A backup or restore is already running for this server');
  running.add(server.id);
  let stage = null;
  let oldWorld = null;
  try {
    const service = await serviceStatus(server);
    if (service.state === 'active' || service.state === 'activating' || service.state === 'deactivating') {
      throw new Error('Stop the Luanti server before restoring a backup. This prevents the server from writing into the world during restoration.');
    }
    const archive = await backupPath(server.id, name);
    const world = path.resolve(server.worldDir);
    const parent = path.dirname(world);
    const base = path.basename(world);
    await fs.access(parent);
    // Only accept archives generated for this exact world's top-level folder.
    const verboseListing = await runTar(['--list', '--verbose', '--gzip', '--file', archive]);
    const entries = verboseListing.stdout.split('\n').filter(Boolean);
    if (!entries.length || entries.length > 2_000_000) throw new Error('Backup archive has an invalid file list');
    if (entries.some(line => !['-', 'd'].includes(line[0]))) throw new Error('Backup archive contains a link or special filesystem entry and cannot be restored.');
    const listing = await runTar(['--list', '--gzip', '--file', archive]);
    for (const member of listing.stdout.split('\n').filter(Boolean)) {
      const normalized = member.replace(/\\/g, '/').replace(/\/$/, '');
      if (normalized.startsWith('/') || normalized.split('/').some(part => part === '..') || (normalized && normalized.split('/')[0] !== base)) {
        throw new Error('Backup archive contains an unsafe path or belongs to a different world');
      }
    }
    const tempRoot = path.join(parent, `.luanti-restore-${server.id}-${randomUUID()}`);
    await fs.mkdir(tempRoot, { mode: 0o700 });
    stage = path.join(tempRoot, base);
    try {
      await runTar(['--extract', '--gzip', '--file', archive, '--directory', tempRoot, '--no-same-owner', '--no-same-permissions']);
      const marker = await fs.lstat(path.join(stage, 'world.mt'));
      if (!marker.isFile() || marker.isSymbolicLink()) throw new Error('The archive does not contain a valid world.mt file');
      // Preserve the current world as a separate backup before swapping directories.
      const safety = await createBackup(server, { reason: 'pre-restore', alreadyLocked: true });
      oldWorld = path.join(parent, `.luanti-before-restore-${server.id}-${randomUUID()}`);
      await fs.rename(world, oldWorld);
      try { await fs.rename(stage, world); }
      catch (error) { await fs.rename(oldWorld, world); oldWorld = null; throw error; }
      await fs.rm(tempRoot, { recursive: true, force: true });
      await fs.rm(oldWorld, { recursive: true, force: true }).catch(() => {});
      oldWorld = null;
      return { ok: true, safetyBackup: safety.name, restored: name };
    } catch (error) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  } finally {
    running.delete(server.id);
  }
}

export function startBackupScheduler(logger = console) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const server of getServers()) {
        const policy = getBackupPolicy(server.id);
        if (!policy.enabled || running.has(server.id)) continue;
        const last = policy.lastRun ? Date.parse(policy.lastRun) : 0;
        if (Date.now() - last < policy.intervalHours * 3600_000) continue;
        try {
          const result = await createBackup(server, { reason: 'scheduled', retention: policy.retention });
          setSetting(KEY(server.id), JSON.stringify({ ...policy, lastRun: result.createdAt, lastError: null }));
          logger.info?.({ server: server.id, backup: result.name }, 'Scheduled Luanti backup created');
        } catch (error) {
          setSetting(KEY(server.id), JSON.stringify({ ...policy, lastRun: new Date().toISOString(), lastError: error.message }));
          logger.error?.({ err: error, server: server.id }, 'Scheduled Luanti backup failed');
        }
      }
    } finally { busy = false; }
  };
  const timer = setInterval(tick, 60_000);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}
