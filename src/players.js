import fs from 'node:fs/promises';
import path from 'node:path';

export const NAME_RE = /^[A-Za-z0-9_-]{1,30}$/;

async function readWorldMt(server) {
  try {
    const text = await fs.readFile(path.join(server.worldDir, 'world.mt'), 'utf8');
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  } catch {
    return {};
  }
}

const iso = (sec) => (Number(sec) > 0 ? new Date(Number(sec) * 1000).toISOString() : null);

/** All accounts that have ever joined, from the world's auth database. Passwords are never read. */
export async function registeredPlayers(server) {
  const mt = await readWorldMt(server);
  const backend = mt.auth_backend || 'files';
  try {
    if (backend === 'sqlite3') {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(path.join(server.worldDir, 'auth.sqlite'), { readOnly: true });
      try {
        const rows = db.prepare('SELECT id, name, last_login FROM auth ORDER BY last_login DESC LIMIT 5000').all();
        const privs = new Map();
        for (const r of db.prepare('SELECT id, privilege FROM user_privileges').all()) {
          if (!privs.has(r.id)) privs.set(r.id, []);
          privs.get(r.id).push(r.privilege);
        }
        return { backend, players: rows.map((r) => ({ name: r.name, lastLogin: iso(r.last_login), privs: privs.get(r.id) || [] })) };
      } finally {
        db.close();
      }
    }
    if (backend === 'files') {
      const text = await fs.readFile(path.join(server.worldDir, 'auth.txt'), 'utf8');
      const players = [];
      for (const line of text.split(/\r?\n/)) {
        const [name, , privs, last] = line.split(':');
        if (name) players.push({ name, lastLogin: iso(last), privs: privs ? privs.split(',').filter(Boolean) : [] });
      }
      players.sort((a, b) => String(b.lastLogin).localeCompare(String(a.lastLogin)));
      return { backend, players };
    }
    return { backend, players: [], error: `Unsupported auth backend "${backend}"` };
  } catch (e) {
    if (e.code === 'ENOENT' || /no such table/.test(e.message)) return { backend, players: [] };
    return { backend, players: [], error: `Could not read the player database: ${e.message}` };
  }
}

/** ipban.txt holds one "ip|name" entry per line. */
export async function bannedEntries(server) {
  try {
    const text = await fs.readFile(path.join(server.worldDir, 'ipban.txt'), 'utf8');
    return text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        const [ip, name] = l.split('|');
        return { ip: ip || '', name: name || '' };
      });
  } catch {
    return [];
  }
}

let lastId = 0;

/** Queues a command for the bridge mod. Only works while the mod is reporting live status. */
export async function sendCommand(server, command) {
  lastId = Math.max(Date.now(), lastId + 1);
  const line = `${lastId}\t${JSON.stringify(command)}\n`;
  await fs.appendFile(path.join(server.worldDir, 'dashboard_commands.txt'), line);
}
