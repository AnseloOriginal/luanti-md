import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = path.resolve(process.env.DASHBOARD_DATA || path.join(ROOT, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

export const settings = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 8080),
  trustProxy: process.env.TRUST_PROXY === '1',
};

const db = new DatabaseSync(path.join(DATA_DIR, 'dashboard.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS app_settings (settingKey TEXT PRIMARY KEY, settingValue TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS totp (
    username TEXT PRIMARY KEY, secretCiphertext TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, lastStep INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY, passwordHash TEXT NOT NULL, updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT, systemd TEXT NOT NULL DEFAULT 'system',
    sudo INTEGER NOT NULL DEFAULT 0, worldDir TEXT NOT NULL, modsDir TEXT, configFile TEXT, logFile TEXT,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const serverColumns = db.prepare('PRAGMA table_info(servers)').all().map(column => column.name);
if (!serverColumns.includes('modsDir')) db.exec('ALTER TABLE servers ADD COLUMN modsDir TEXT');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
function normalize(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Server details must be an object');
  if (!ID_RE.test(raw.id || '')) throw new Error('ID must use lowercase letters, numbers and hyphens (max 32 characters)');
  for (const key of ['worldDir', 'modsDir', 'configFile', 'logFile']) {
    if (raw[key] && (!path.isAbsolute(raw[key]) || raw[key].includes('\0'))) throw new Error(`${key} must be an absolute path`);
  }
  if (!raw.worldDir) throw new Error('World directory is required');
  const worldRoot = path.parse(path.resolve(raw.worldDir)).root;
  if (path.resolve(raw.worldDir) === worldRoot || path.dirname(path.resolve(raw.worldDir)) === worldRoot) throw new Error('Choose a world directory below a dedicated parent folder, not the filesystem root.');
  if (raw.modsDir && path.resolve(raw.modsDir) === path.parse(path.resolve(raw.modsDir)).root) throw new Error('The mods directory cannot be the filesystem root.');
  if (raw.unit && !/^[A-Za-z0-9@:._-]+$/.test(raw.unit)) throw new Error('Invalid systemd unit name');
  return {
    id: raw.id, name: String(raw.name || raw.id).slice(0, 80), unit: raw.unit || null,
    systemd: raw.systemd === 'user' ? 'user' : 'system', sudo: Boolean(raw.sudo),
    worldDir: path.resolve(raw.worldDir), modsDir: raw.modsDir ? path.resolve(raw.modsDir) : null, configFile: raw.configFile ? path.resolve(raw.configFile) : null,
    logFile: raw.logFile ? path.resolve(raw.logFile) : null,
  };
}

// One-time migration: preserve existing installations without requiring users to edit JSON.
const legacy = path.join(DATA_DIR, 'servers.json');
if (db.prepare('SELECT COUNT(*) AS n FROM servers').get().n === 0 && fs.existsSync(legacy)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(legacy, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : parsed.servers;
    if (Array.isArray(list)) for (const item of list) {
      const s = normalize(item);
      db.prepare(`INSERT OR IGNORE INTO servers(id,name,unit,systemd,sudo,worldDir,modsDir,configFile,logFile)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(s.id,s.name,s.unit,s.systemd,s.sudo?1:0,s.worldDir,s.modsDir,s.configFile,s.logFile);
    }
    fs.renameSync(legacy, `${legacy}.migrated`);
  } catch (error) {
    console.error('Could not migrate legacy servers.json:', error.message);
  }
}

export function getServers() {
  return db.prepare('SELECT id,name,unit,systemd,sudo,worldDir,modsDir,configFile,logFile FROM servers ORDER BY name COLLATE NOCASE').all()
    .map(s => ({ ...s, sudo: Boolean(s.sudo) }));
}
export function getServer(id) { return getServers().find(s => s.id === id) || null; }
export function saveServer(raw) {
  const s = normalize(raw);
  db.prepare(`INSERT INTO servers(id,name,unit,systemd,sudo,worldDir,modsDir,configFile,logFile,updatedAt)
    VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,unit=excluded.unit,systemd=excluded.systemd,
    sudo=excluded.sudo,worldDir=excluded.worldDir,modsDir=excluded.modsDir,configFile=excluded.configFile,logFile=excluded.logFile,
    updatedAt=CURRENT_TIMESTAMP`).run(s.id,s.name,s.unit,s.systemd,s.sudo?1:0,s.worldDir,s.modsDir,s.configFile,s.logFile);
  return s;
}
export function removeServer(id) { return db.prepare('DELETE FROM servers WHERE id=?').run(id).changes > 0; }

export function getUserRecord(username) {
  return db.prepare('SELECT username, passwordHash, updatedAt FROM users WHERE username=?').get(username) || null;
}
export function getUserRecords() {
  return db.prepare('SELECT username, passwordHash, updatedAt FROM users ORDER BY username').all();
}
export function saveUserRecord(username, passwordHash) {
  db.prepare(`INSERT INTO users(username,passwordHash,updatedAt) VALUES(?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(username) DO UPDATE SET passwordHash=excluded.passwordHash,updatedAt=CURRENT_TIMESTAMP`).run(username,passwordHash);
}

export function getTotpRecord(username) {
  const row = db.prepare('SELECT username, secretCiphertext, enabled, lastStep FROM totp WHERE username=?').get(username);
  return row ? { ...row, enabled: Boolean(row.enabled) } : null;
}
export function saveTotpRecord(username, secretCiphertext, enabled = false, lastStep = 0) {
  db.prepare(`INSERT INTO totp(username,secretCiphertext,enabled,lastStep) VALUES(?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET secretCiphertext=excluded.secretCiphertext,enabled=excluded.enabled,lastStep=excluded.lastStep`)
    .run(username, secretCiphertext, enabled ? 1 : 0, lastStep);
}
export function removeTotpRecord(username) {
  return db.prepare('DELETE FROM totp WHERE username=?').run(username).changes > 0;
}

export function getSetting(key) {
  return db.prepare('SELECT settingValue FROM app_settings WHERE settingKey=?').get(key)?.settingValue ?? null;
}
export function setSetting(key, value) {
  db.prepare(`INSERT INTO app_settings(settingKey,settingValue) VALUES(?,?)
    ON CONFLICT(settingKey) DO UPDATE SET settingValue=excluded.settingValue`).run(key, String(value));
}
export function deleteSetting(key) {
  return db.prepare('DELETE FROM app_settings WHERE settingKey=?').run(key).changes > 0;
}
