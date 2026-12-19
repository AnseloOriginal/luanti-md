import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = path.resolve(process.env.DASHBOARD_DATA || path.join(ROOT, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

export const settings = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 8080),
  trustProxy: process.env.TRUST_PROXY === '1',
};

const SERVERS_FILE = path.join(DATA_DIR, 'servers.json');
let cache = { mtime: 0, servers: [] };

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

function normalize(raw, i) {
  const where = `servers.json entry #${i + 1}`;
  if (!raw || typeof raw !== 'object') throw new Error(`${where}: must be an object`);
  if (!ID_RE.test(raw.id || '')) throw new Error(`${where}: "id" must be lowercase letters, digits, dashes`);
  for (const key of ['worldDir', 'configFile', 'logFile']) {
    if (raw[key] && !path.isAbsolute(raw[key])) throw new Error(`${where}: "${key}" must be an absolute path`);
  }
  if (!raw.worldDir) throw new Error(`${where}: "worldDir" is required`);
  const systemd = raw.systemd === 'user' ? 'user' : 'system';
  if (raw.unit && !/^[A-Za-z0-9@:._-]+$/.test(raw.unit)) throw new Error(`${where}: invalid "unit"`);
  return {
    id: raw.id,
    name: raw.name || raw.id,
    unit: raw.unit || null,
    systemd,
    sudo: Boolean(raw.sudo),
    worldDir: raw.worldDir,
    configFile: raw.configFile || null,
    logFile: raw.logFile || null,
  };
}

/** Servers are re-read when servers.json changes, so no restart is needed after editing it. */
export function getServers() {
  let st;
  try {
    st = fs.statSync(SERVERS_FILE);
  } catch {
    return [];
  }
  if (st.mtimeMs === cache.mtime) return cache.servers;
  const parsed = JSON.parse(fs.readFileSync(SERVERS_FILE, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : parsed.servers;
  if (!Array.isArray(list)) throw new Error('servers.json must contain a "servers" array');
  const servers = list.map(normalize);
  const ids = new Set();
  for (const s of servers) {
    if (ids.has(s.id)) throw new Error(`servers.json: duplicate id "${s.id}"`);
    ids.add(s.id);
  }
  cache = { mtime: st.mtimeMs, servers };
  return servers;
}

export function getServer(id) {
  return getServers().find((s) => s.id === id) || null;
}
