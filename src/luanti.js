import fs from 'node:fs/promises';
import path from 'node:path';

/** Parses minetest.conf / luanti.conf into a Map of key -> raw value. Comments and groups are skipped. */
export function parseConf(text) {
  const out = new Map();
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    if (inBlock) {
      if (raw.trim().endsWith('"""')) inBlock = false;
      continue;
    }
    const line = raw.trim();
    if (!line || line.startsWith('#') || line === '}') continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    const val = line.slice(i + 1).trim();
    if (val.startsWith('"""') && !(val.length >= 6 && val.endsWith('"""'))) inBlock = true;
    out.set(key, val);
  }
  return out;
}

export async function readConf(server) {
  if (!server.configFile) return new Map();
  try {
    return parseConf(await fs.readFile(server.configFile, 'utf8'));
  } catch {
    return new Map();
  }
}

/** The companion mod writes this file every few seconds. A stale file means the mod is not running. */
export async function readBridge(server) {
  const file = path.join(server.worldDir, 'dashboard_status.json');
  try {
    const [text, st] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
    const data = JSON.parse(text);
    const ageMs = Date.now() - st.mtimeMs;
    return {
      ...data,
      players: Array.isArray(data.players) ? data.players : [],
      blocked: Array.isArray(data.blocked) ? data.blocked : [],
      ageMs,
      fresh: ageMs < 15000,
    };
  } catch {
    return null;
  }
}

export async function serverSummary(server, service) {
  const conf = await readConf(server);
  const bridge = await readBridge(server);
  // Servers without a systemd unit (tmux, Docker...) are judged by the bridge heartbeat alone.
  const live = bridge && bridge.fresh && (service.state === 'active' || service.state === 'unmanaged');
  return {
    id: server.id,
    name: server.name,
    managed: Boolean(server.unit),
    service,
    settings: {
      name: conf.get('server_name') || null,
      port: Number(conf.get('port')) || 30000,
      maxUsers: Number(conf.get('max_users')) || 15,
    },
    bridge: bridge
      ? {
          live: Boolean(live),
          ageMs: bridge.ageMs,
          version: bridge.version || null,
          game: bridge.game || null,
          maxLag: typeof bridge.max_lag === 'number' ? bridge.max_lag : null,
          uptime: typeof bridge.uptime === 'number' ? bridge.uptime : null,
        }
      : { live: false },
    players: live ? bridge.players : [],
  };
}
