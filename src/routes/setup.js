import fs from 'node:fs/promises';
import path from 'node:path';
import { saveServer, getServers } from '../config.js';
import { audit } from '../audit.js';
import { discoverInstallation } from '../discovery.js';

async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }

export default async function setupRoutes(app) {
  app.get('/api/setup/discover', async () => {
    const roots = process.env.LUANTI_DISCOVERY_ROOTS ? process.env.LUANTI_DISCOVERY_ROOTS.split(':').filter(Boolean) : undefined;
    return discoverInstallation({ roots });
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
    if (body.configFile && !(await exists(body.configFile))) return reply.code(400).send({ error: 'The selected configuration file does not exist.' });
    if (body.modsDir) { try { if (!(await fs.stat(body.modsDir)).isDirectory()) return reply.code(400).send({ error: 'The mods path must be a directory.' }); } catch { return reply.code(400).send({ error: 'The selected mods directory does not exist or is not accessible.' }); } }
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
