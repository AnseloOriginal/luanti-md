import path from 'node:path';
import { getServer, getServers } from '../config.js';
import { audit } from '../audit.js';
import { serverSummary } from '../luanti.js';
import { ACTIONS, serviceAction, serviceStatus } from '../systemd.js';

export default async function serversRoutes(app) {
  app.decorateRequest('lserver', null);

  app.addHook('preHandler', async (req, reply) => {
    if (!req.params || !req.params.id) return;
    req.lserver = getServer(req.params.id);
    if (!req.lserver) return reply.code(404).send({ error: 'Unknown server' });
  });

  app.get('/api/servers', async (req, reply) => {
    let servers;
    try {
      const allServers = getServers();
      servers = req.account?.role === 'owner' || req.account?.serverIds?.[0] === '*'
        ? allServers
        : allServers.filter(server => req.account?.serverIds?.includes(server.id));
    } catch (e) {
      return reply.code(500).send({ error: `server registry: ${e.message}` });
    }
    const out = await Promise.all(
      servers.map(async (s) => {
        const service = await serviceStatus(s);
        return { id: s.id, name: s.name, state: service.state, modsDir: s.modsDir, worldLibraryDir: path.dirname(s.worldDir) };
      }),
    );
    return { servers: out };
  });

  app.get('/api/servers/:id/status', async (req) => {
    const service = await serviceStatus(req.lserver);
    return serverSummary(req.lserver, service);
  });

  app.post('/api/servers/:id/action', async (req, reply) => {
    const action = (req.body || {}).action;
    if (!ACTIONS.includes(action)) return reply.code(400).send({ error: 'Action must be start, stop or restart' });
    const result = await serviceAction(req.lserver, action);
    audit(req.user, req.lserver.id, `${action}: ${result.ok ? 'ok' : result.message}`);
    if (!result.ok) return reply.code(500).send({ error: result.message });
    return { ok: true };
  });
}
