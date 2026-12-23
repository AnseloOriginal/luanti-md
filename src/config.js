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
    username TEXT PRIMARY KEY, passwordHash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin', active INTEGER NOT NULL DEFAULT 1,
    serverIds TEXT NOT NULL DEFAULT '[]', permissions TEXT NOT NULL DEFAULT '[]',
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT, systemd TEXT NOT NULL DEFAULT 'system',
    sudo INTEGER NOT NULL DEFAULT 0, worldDir TEXT NOT NULL, modsDir TEXT, configFile TEXT, logFile TEXT,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS server_network (
    serverId TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    localPort INTEGER NOT NULL DEFAULT 30000,
    publicHostname TEXT, publicIp TEXT, publicPort INTEGER, tunnelName TEXT,
    tunnelConfigured INTEGER NOT NULL DEFAULT 0,
    announce INTEGER NOT NULL DEFAULT 0,
    announceSendPlayers INTEGER NOT NULL DEFAULT 0,
    serverUrl TEXT,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const userColumns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
if (!userColumns.includes('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'");
if (!userColumns.includes('active')) db.exec('ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
if (!userColumns.includes('serverIds')) db.exec("ALTER TABLE users ADD COLUMN serverIds TEXT NOT NULL DEFAULT '[]'");
if (!userColumns.includes('permissions')) db.exec("ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]'");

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

export function getServerNetwork(id) {
  const row = db.prepare('SELECT serverId,localPort,publicHostname,publicIp,publicPort,tunnelName,tunnelConfigured,announce,announceSendPlayers,serverUrl,updatedAt FROM server_network WHERE serverId=?').get(id);
  if (!row) return {
    serverId: id, localPort: 30000, publicHostname: null, publicIp: null, publicPort: null,
    tunnelName: null, tunnelConfigured: false, announce: false, announceSendPlayers: false, serverUrl: null,
  };
  return { ...row, tunnelConfigured: Boolean(row.tunnelConfigured), announce: Boolean(row.announce), announceSendPlayers: Boolean(row.announceSendPlayers) };
}
export function saveServerNetwork(id, value) {
  db.prepare(`INSERT INTO server_network(serverId,localPort,publicHostname,publicIp,publicPort,tunnelName,tunnelConfigured,announce,announceSendPlayers,serverUrl,updatedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(serverId) DO UPDATE SET localPort=excluded.localPort,publicHostname=excluded.publicHostname,
    publicIp=excluded.publicIp,publicPort=excluded.publicPort,tunnelName=excluded.tunnelName,
    tunnelConfigured=excluded.tunnelConfigured,announce=excluded.announce,
    announceSendPlayers=excluded.announceSendPlayers,serverUrl=excluded.serverUrl,updatedAt=CURRENT_TIMESTAMP`)
    .run(id,value.localPort,value.publicHostname,value.publicIp,value.publicPort,value.tunnelName,
      value.tunnelConfigured?1:0,value.announce?1:0,value.announceSendPlayers?1:0,value.serverUrl);
  return getServerNetwork(id);
}


db.exec(`
  CREATE TABLE IF NOT EXISTS playit_tunnels (
    slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 1 AND 4),
    localPort INTEGER,
    name TEXT,
    publicHostname TEXT,
    publicIp TEXT,
    publicPort INTEGER,
    configured INTEGER NOT NULL DEFAULT 0,
    serverId TEXT REFERENCES servers(id) ON DELETE SET NULL,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  INSERT OR IGNORE INTO playit_tunnels(slot) VALUES(1),(2),(3),(4);
`);
const playitTunnelColumns = db.prepare('PRAGMA table_info(playit_tunnels)').all().map(column => column.name);
if (!playitTunnelColumns.includes('localPort')) db.exec('ALTER TABLE playit_tunnels ADD COLUMN localPort INTEGER');
db.exec(`UPDATE playit_tunnels SET localPort=COALESCE(
  (SELECT localPort FROM server_network WHERE serverId=playit_tunnels.serverId),30000
) WHERE serverId IS NOT NULL AND localPort IS NULL`);

// Migrate existing per-server tunnel records into the four shared slots once.
if (db.prepare('SELECT COUNT(*) AS n FROM playit_tunnels WHERE configured=1 OR serverId IS NOT NULL').get().n === 0) {
  const legacyTunnels = db.prepare(`SELECT serverId,localPort,tunnelName,publicHostname,publicIp,publicPort
    FROM server_network WHERE tunnelConfigured=1 AND publicHostname IS NOT NULL AND publicPort IS NOT NULL
    ORDER BY updatedAt,serverId LIMIT 4`).all();
  const updateTunnel = db.prepare(`UPDATE playit_tunnels SET localPort=?,name=?,publicHostname=?,publicIp=?,publicPort=?,
    configured=1,serverId=?,updatedAt=CURRENT_TIMESTAMP WHERE slot=?`);
  legacyTunnels.forEach((item, index) => updateTunnel.run(item.localPort,item.tunnelName,item.publicHostname,item.publicIp,item.publicPort,item.serverId,index+1));
}


export function getPlayitTunnels() {
  return db.prepare(`SELECT t.slot,t.localPort,t.name,t.publicHostname,t.publicIp,t.publicPort,t.configured,t.serverId,
    s.name AS serverName,t.updatedAt
    FROM playit_tunnels t LEFT JOIN servers s ON s.id=t.serverId ORDER BY t.slot`).all()
    .map(row => ({ ...row, configured: Boolean(row.configured) }));
}
export function savePlayitTunnels(tunnels) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare(`UPDATE playit_tunnels SET localPort=?,name=?,publicHostname=?,publicIp=?,publicPort=?,
      configured=?,serverId=?,updatedAt=CURRENT_TIMESTAMP WHERE slot=?`);
    for (const tunnel of tunnels) update.run(tunnel.localPort,tunnel.name,tunnel.publicHostname,tunnel.publicIp,tunnel.publicPort,
      tunnel.configured?1:0,tunnel.serverId,tunnel.slot);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getPlayitTunnels();
}

function userRow(row) {
  if (!row) return null;
  let serverIds = [];
  try { serverIds = JSON.parse(row.serverIds || '[]'); } catch {}
  let permissions = [];
  try { permissions = JSON.parse(row.permissions || '[]'); } catch {}
  return { ...row, active: Boolean(row.active), serverIds: Array.isArray(serverIds) ? serverIds : [], permissions: Array.isArray(permissions) ? permissions : [] };
}
export function getUserRecord(username) {
  return userRow(db.prepare('SELECT username,passwordHash,role,active,serverIds,permissions,updatedAt FROM users WHERE username=?').get(username));
}
export function getUserRecords() {
  return db.prepare('SELECT username,passwordHash,role,active,serverIds,permissions,updatedAt FROM users ORDER BY username').all().map(userRow);
}
export function saveUserRecord(username, passwordHash, options = {}) {
  const current = getUserRecord(username);
  const role = options.role || current?.role || 'admin';
  const active = options.active === undefined ? (current?.active ?? true) : Boolean(options.active);
  const serverIds = options.serverIds === undefined ? (current ? current.serverIds : ['*']) : options.serverIds;
  const permissions = options.permissions === undefined ? (current?.permissions || []) : options.permissions;
  db.prepare(`INSERT INTO users(username,passwordHash,role,active,serverIds,permissions,updatedAt) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(username) DO UPDATE SET passwordHash=excluded.passwordHash,role=excluded.role,
    active=excluded.active,serverIds=excluded.serverIds,permissions=excluded.permissions,updatedAt=CURRENT_TIMESTAMP`)
    .run(username,passwordHash,role,active ? 1 : 0,JSON.stringify(serverIds),JSON.stringify(permissions));
}
export function updateUserRecord(username, options = {}) {
  const current = getUserRecord(username);
  if (!current) return null;
  const role = options.role ?? current.role;
  const active = options.active === undefined ? current.active : Boolean(options.active);
  const serverIds = options.serverIds === undefined ? current.serverIds : options.serverIds;
  const permissions = options.permissions === undefined ? current.permissions : options.permissions;
  db.prepare('UPDATE users SET role=?,active=?,serverIds=?,permissions=?,updatedAt=CURRENT_TIMESTAMP WHERE username=?')
    .run(role,active ? 1 : 0,JSON.stringify(serverIds),JSON.stringify(permissions),username);
  return getUserRecord(username);
}
export function deleteUserRecord(username) {
  db.prepare('DELETE FROM users WHERE username=?').run(username);
  db.prepare('DELETE FROM totp WHERE username=?').run(username);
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
