import fs from 'node:fs/promises';
import path from 'node:path';
import { saveServer, getServers } from '../config.js';
import { audit } from '../audit.js';

const CANDIDATE_ROOTS = ['/opt/luanti', '/var/lib/luanti', '/srv/luanti', '/home/luanti', '/home/minetest'];
const CONFIG_NAMES = ['luanti.conf', 'minetest.conf'];
const MOD_DIRS = ['/opt/luanti/luanti/mods','/opt/luanti/mods','/usr/share/luanti/mods','/usr/share/games/minetest/mods','/home/luanti/.minetest/mods'];
const WORLD_MARKER = 'world.mt';

async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }
async function walkWorlds(root, depth = 0, out = []) {
  if (depth > 4 || out.length >= 100) return out;
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return out; }
  if (entries.some(e => e.isFile() && e.name === WORLD_MARKER)) {
    out.push({ worldDir: root, name: path.basename(root) });
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || ['node_modules','.git','cache'].includes(entry.name)) continue;
    await walkWorlds(path.join(root, entry.name), depth + 1, out);
  }
  return out;
}

export default async function setupRoutes(app) {
  app.get('/api/setup/discover', async () => {
    const worlds = [];
    for (const root of CANDIDATE_ROOTS) await walkWorlds(root, 0, worlds);
    const configs = [];
    for (const root of ['/etc/luanti', '/etc/minetest', '/opt/luanti', '/home/luanti/.minetest', '/home/luanti/.config/luanti']) {
      for (const name of CONFIG_NAMES) {
        const file = path.join(root, name);
        if (await exists(file)) configs.push(file);
      }
    }
    const modDirs = [];
    for (const dir of MOD_DIRS) if (await exists(dir)) modDirs.push(dir);
    let units = [];
    try {
      const { execFile } = await import('node:child_process');
      const output = await new Promise(resolve => execFile('systemctl', ['list-unit-files','--type=service','--no-legend','--no-pager'], { timeout: 8000 }, (_, stdout) => resolve(String(stdout || ''))));
      units = output.split('\n').map(line => line.trim().split(/\s+/)[0]).filter(name => /(?:luanti|minetest)/i.test(name) && name.endsWith('.service'));
    } catch {}
    return { worlds, configs, units, modDirs };
  });


  app.get('/api/servers/:id/settings', async (req, reply) => {
    const { getServer } = await import('../config.js');
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    return { server };
  });

  app.post('/api/servers', async (req, reply) => {
    const body = req.body || {};
    if (!body.worldDir || !path.isAbsolute(body.worldDir)) return reply.code(400).send({ error: 'Choose an absolute world directory' });
    const worldDir = path.resolve(body.worldDir);
    if (!(await exists(path.join(worldDir, 'world.mt')))) return reply.code(400).send({ error: 'That directory does not contain world.mt; choose a Luanti world directory.' });
    if (body.configFile && !(await exists(body.configFile))) return reply.code(400).send({ error: 'The selected configuration file does not exist.' });\n    if (body.modsDir) { try { if (!(await fs.stat(body.modsDir)).isDirectory()) return reply.code(400).send({ error: 'The mods path must be a directory.' }); } catch { return reply.code(400).send({ error: 'The selected mods directory does not exist or is not accessible.' }); } }
    try {
      const server = saveServer({ ...body, worldDir });
      audit(req.user, server.id, 'server registered or updated from setup');
      return { ok: true, server: { id: server.id, name: server.name } };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.delete('/api/servers/:id', async (req, reply) => {
    const { getServer, removeServer } = await import('../config.js');
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    removeServer(server.id);
    audit(req.user, server.id, 'server removed from dashboard (world files untouched)');
    return { ok: true };
  });
}
