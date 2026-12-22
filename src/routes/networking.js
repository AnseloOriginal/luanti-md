import net from 'node:net';
import { getServers, getServerNetwork, getPlayitTunnels, savePlayitTunnels, saveServerNetwork } from '../config.js';
import { audit } from '../audit.js';

function validHost(value) {
  if (!value) return true;
  if (value.length > 253 || /[\\s/:?#@]/.test(value)) return false;
  if (net.isIP(value)) return true;
  return value.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}

export default async function networkingRoutes(app) {
  app.get('/api/networking', async req => {
    const allServers = getServers();
    const visibleServers = req.account?.role === 'owner' || req.account?.serverIds?.[0] === '*'
      ? allServers
      : allServers.filter(server => req.account?.serverIds?.includes(server.id));
    const visibleIds = new Set(visibleServers.map(server => server.id));
    return {
      tunnels: getPlayitTunnels().map(tunnel => visibleIds.has(tunnel.serverId) || !tunnel.serverId
        ? tunnel
        : { ...tunnel, serverId:null, serverName:'Assigned to another world' }),
      servers: visibleServers.map(server => {
        const network = getServerNetwork(server.id);
        return { id:server.id, name:server.name, localPort:network.localPort, announce:network.announce };
      }),
    };
  });

  app.put('/api/networking', async (req, reply) => {
    if (req.account?.role !== 'owner') return reply.code(403).send({ error: 'Only the Owner can manage the shared Playit tunnel pool.' });
    const input = req.body?.tunnels;
    if (!Array.isArray(input) || input.length !== 4) return reply.code(400).send({ error: 'Submit all four tunnel slots together.' });

    const servers = getServers();
    const serverById = new Map(servers.map(server => [server.id, server]));
    const assigned = new Set();
    const normalized = [];
    for (let index = 0; index < 4; index++) {
      const raw = input[index] || {};
      const slot = Number(raw.slot);
      if (slot !== index + 1) return reply.code(400).send({ error: 'Tunnel slots must be numbered 1 through 4 in order.' });
      const name = String(raw.name || '').trim().slice(0, 100) || null;
      const publicHostname = String(raw.publicHostname || '').trim().toLowerCase() || null;
      const publicIp = String(raw.publicIp || '').trim() || null;
      const publicPort = raw.publicPort === '' || raw.publicPort == null ? null : Number(raw.publicPort);
      const configured = Boolean(raw.configured);
      const serverId = raw.serverId ? String(raw.serverId) : null;
      if (!validHost(publicHostname)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': enter a valid hostname or IP without protocol or port.' });
      if (publicIp && net.isIP(publicIp) === 0) return reply.code(400).send({ error: 'Tunnel ' + slot + ': public IP must be a valid IPv4 or IPv6 address.' });
      if (publicPort !== null && (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535)) {
        return reply.code(400).send({ error: 'Tunnel ' + slot + ': public UDP port must be between 1 and 65535.' });
      }
      if (configured && (!publicHostname || !publicPort)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': enter its public hostname and UDP port before marking it configured.' });
      if (serverId) {
        if (!configured) return reply.code(400).send({ error: 'Configure a tunnel before assigning it to a world.' });
        if (!serverById.has(serverId)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': selected world no longer exists.' });
        if (assigned.has(serverId)) return reply.code(409).send({ error: 'A world can only be assigned to one Playit tunnel.' });
        assigned.add(serverId);
        const current = getServerNetwork(serverId);
        if (current.announce && (publicPort !== current.localPort || !publicHostname || net.isIP(publicHostname) ||
            current.publicHostname !== publicHostname || current.publicPort !== publicPort)) {
          return reply.code(409).send({ error: 'Disable public listing for ' + serverById.get(serverId).name + ' before changing its announced public endpoint.' });
        }
      }
      normalized.push({ slot, name, publicHostname, publicIp, publicPort, configured, serverId });
    }

    const previous = getPlayitTunnels();
    const previousByServer = new Map(previous.filter(t => t.serverId).map(t => [t.serverId, t]));
    const nextByServer = new Map(normalized.filter(t => t.serverId).map(t => [t.serverId, t]));
    for (const server of servers) {
      const current = getServerNetwork(server.id);
      const next = nextByServer.get(server.id);
      if (next) {
        saveServerNetwork(server.id, {
          ...current, tunnelName: next.name, publicHostname: next.publicHostname,
          publicIp: next.publicIp, publicPort: next.publicPort, tunnelConfigured: true,
        });
      } else if (previousByServer.has(server.id)) {
        if (current.announce) return reply.code(409).send({ error: 'Disable public listing for ' + server.name + ' before unassigning its Playit tunnel.' });
        saveServerNetwork(server.id, {
          ...current, tunnelName: null, publicHostname: null, publicIp: null,
          publicPort: null, tunnelConfigured: false, announce: false, announceSendPlayers: false,
        });
      }
    }
    const tunnels = savePlayitTunnels(normalized);
    audit(req.user, '-', 'updated shared Playit tunnel pool and world assignments');
    return { ok: true, tunnels };
  });
}
