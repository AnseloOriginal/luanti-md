import { getServer } from '../config.js';
import { audit } from '../audit.js';
import { readBridge } from '../luanti.js';
import { bannedEntries, NAME_RE, registeredPlayers, sendCommand } from '../players.js';

const clean = (v, max) => String(v ?? '').replace(/[\r\n\t\u0000-\u001f]+/g, ' ').trim().slice(0, max);

export default async function playersRoutes(app) {
  app.decorateRequest('lserver', null);
  app.addHook('preHandler', async (req, reply) => {
    req.lserver = getServer(req.params.id);
    if (!req.lserver) return reply.code(404).send({ error: 'Unknown server' });
  });

  async function requireLive(req, reply) {
    const b = await readBridge(req.lserver);
    if (!b || !b.fresh) {
      reply.code(409).send({ error: 'The dashboard_bridge mod is not reporting. Is the server running with the mod enabled?' });
      return null;
    }
    return b;
  }

  app.get('/api/servers/:id/players', async (req) => {
    const [bridge, registered, bans] = await Promise.all([readBridge(req.lserver), registeredPlayers(req.lserver), bannedEntries(req.lserver)]);
    const live = Boolean(bridge && bridge.fresh);
    return {
      live,
      online: live ? bridge.players : [],
      registered: registered.players,
      authBackend: registered.backend,
      registeredError: registered.error || null,
      blocked: live ? bridge.blocked : [],
      bans,
    };
  });

  app.post('/api/servers/:id/players/:name/kick', async (req, reply) => {
    const { name } = req.params;
    if (!NAME_RE.test(name)) return reply.code(400).send({ error: 'Invalid player name' });
    const bridge = await requireLive(req, reply);
    if (!bridge) return;
    if (!bridge.players.some((p) => p.name === name)) return reply.code(404).send({ error: `${name} is not online` });
    const reason = clean((req.body || {}).reason, 200);
    await sendCommand(req.lserver, { type: 'kick', name, reason });
    audit(req.user, req.lserver.id, `kick ${name}${reason ? `: ${reason}` : ''}`);
    return { ok: true };
  });

  // Bans are by player name (see the bridge mod). Works for offline players too.
  app.post('/api/servers/:id/players/:name/ban', async (req, reply) => {
    const { name } = req.params;
    if (!NAME_RE.test(name)) return reply.code(400).send({ error: 'Invalid player name' });
    const bridge = await requireLive(req, reply);
    if (!bridge) return;
    const reason = clean((req.body || {}).reason, 200);
    await sendCommand(req.lserver, { type: 'block', name, reason });
    audit(req.user, req.lserver.id, `ban ${name}${reason ? `: ${reason}` : ''}`);
    return { ok: true };
  });

  // Lifts a name ban made here and, if the name or address is in the old IP ban list, that entry too.
  app.post('/api/servers/:id/unban', async (req, reply) => {
    const target = clean((req.body || {}).target, 80);
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(target)) return reply.code(400).send({ error: 'Invalid player name or IP address' });
    const bridge = await requireLive(req, reply);
    if (!bridge) return;
    if (bridge.blocked.some((b) => b.name.toLowerCase() === target.toLowerCase())) await sendCommand(req.lserver, { type: 'unblock', name: target });
    const ipBans = await bannedEntries(req.lserver);
    if (ipBans.some((b) => b.name === target || b.ip === target)) await sendCommand(req.lserver, { type: 'unban', target });
    audit(req.user, req.lserver.id, `unban ${target}`);
    return { ok: true };
  });

  app.post('/api/servers/:id/say', async (req, reply) => {
    const message = clean((req.body || {}).message, 300);
    if (!message) return reply.code(400).send({ error: 'Message is empty' });
    const bridge = await requireLive(req, reply);
    if (!bridge) return;
    await sendCommand(req.lserver, { type: 'say', message });
    audit(req.user, req.lserver.id, `say: ${message}`);
    return { ok: true };
  });
}
