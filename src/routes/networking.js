import net from 'node:net';
import path from 'node:path';
import { DATA_DIR, getServers, getServerNetwork, getPlayitTunnels, savePlayitTunnels, saveServerNetwork } from '../config.js';
import { audit } from '../audit.js';
import { serviceAction, serviceStatus } from '../systemd.js';
import { restoreWorldLocalPort, writeWorldLocalPort } from '../network-config.js';
import { readConf } from '../luanti.js';

function validHost(value) {
  if (!value) return true;
  if (value.length > 253 || /[\s/:?#@]/.test(value)) return false;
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
    const assignedServers = new Set();
    const assignedLocalPorts = new Set();
    const normalized = [];
    for (let index = 0; index < 4; index++) {
      const raw = input[index] || {};
      const slot = Number(raw.slot);
      if (slot !== index + 1) return reply.code(400).send({ error: 'Tunnel slots must be numbered 1 through 4 in order.' });
      const name = String(raw.name || '').trim().slice(0, 100) || null;
      const publicHostname = String(raw.publicHostname || '').trim().toLowerCase() || null;
      const publicIp = String(raw.publicIp || '').trim() || null;
      const publicPort = raw.publicPort === '' || raw.publicPort == null ? null : Number(raw.publicPort);
      const localPort = raw.localPort === '' || raw.localPort == null ? null : Number(raw.localPort);
      const configured = Boolean(raw.configured);
      const serverId = raw.serverId ? String(raw.serverId) : null;
      if (!validHost(publicHostname)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': enter a valid hostname or IP without protocol or port.' });
      if (publicIp && net.isIP(publicIp) === 0) return reply.code(400).send({ error: 'Tunnel ' + slot + ': public IP must be a valid IPv4 or IPv6 address.' });
      if (publicPort !== null && (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535)) {
        return reply.code(400).send({ error: 'Tunnel ' + slot + ': public UDP port must be between 1 and 65535.' });
      }
      if (localPort !== null && (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535)) {
        return reply.code(400).send({ error: 'Tunnel ' + slot + ': local/origin UDP port must be between 1 and 65535.' });
      }
      if (configured && (!publicHostname || !publicPort)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': enter its public hostname and UDP port before marking it configured.' });
      if (serverId) {
        if (!configured) return reply.code(400).send({ error: 'Configure a tunnel before assigning it to a world.' });
        if (!Number.isInteger(localPort)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': enter the local/origin UDP port from Playit before assigning this tunnel.' });
        if (!serverById.has(serverId)) return reply.code(400).send({ error: 'Tunnel ' + slot + ': selected world no longer exists.' });
        if (assignedServers.has(serverId)) return reply.code(409).send({ error: 'A world can only be assigned to one Playit tunnel.' });
        if (assignedLocalPorts.has(localPort)) return reply.code(409).send({ error: 'Two assigned tunnels cannot target the same local UDP port. Give each world its own port.' });
        assignedServers.add(serverId);
        assignedLocalPorts.add(localPort);
        const current = getServerNetwork(serverId);
        if (current.announce && (publicPort !== current.localPort || !publicHostname || net.isIP(publicHostname) ||
            current.publicHostname !== publicHostname || current.publicPort !== publicPort)) {
          return reply.code(409).send({ error: 'Disable public listing for ' + serverById.get(serverId).name + ' before changing its announced public endpoint.' });
        }
      }
      normalized.push({ slot, localPort, name, publicHostname, publicIp, publicPort, configured, serverId });
    }

    const previous = getPlayitTunnels();
    const previousByServer = new Map(previous.filter(t => t.serverId).map(t => [t.serverId, t]));
    const nextByServer = new Map(normalized.filter(t => t.serverId).map(t => [t.serverId, t]));
    for (const server of servers) {
      const current = getServerNetwork(server.id);
      if (previousByServer.has(server.id) && !nextByServer.has(server.id) && current.announce) {
        return reply.code(409).send({ error: 'Disable public listing for ' + server.name + ' before unassigning its Playit tunnel.' });
      }
    }
    // Refuse a new origin port if another registered world is already running on it.
    for (const [serverId, tunnel] of nextByServer) {
      for (const other of servers) {
        if (other.id === serverId || nextByServer.has(other.id)) continue;
        const otherConfig = await readConf(other);
        const otherPort = Number(otherConfig.get('port')) || getServerNetwork(other.id).localPort || 30000;
        if (otherPort !== tunnel.localPort) continue;
        const otherStatus = await serviceStatus(other);
        if (otherStatus.state === 'active') {
          return reply.code(409).send({ error: 'Local UDP port ' + tunnel.localPort + ' is already in use by running world ' + other.name + '.' });
        }
      }
    }
    const configChanges = [];
    const restartedWorlds = [];
    const pendingRestarts = [];

    try {
      for (const [serverId, tunnel] of nextByServer) {
        const server = serverById.get(serverId);
        const change = await writeWorldLocalPort(server, tunnel.localPort, path.join(DATA_DIR, 'backups', server.id));
        if (!change.changed) continue;

        const status = await serviceStatus(server);
        if (server.unit && status.state === 'unknown') {
          await restoreWorldLocalPort(server, change);
          throw new Error('Could not determine whether ' + server.name + ' is running: ' + (status.error || 'systemd status is unknown'));
        }
        configChanges.push({ server, change, wasActive:status.state === 'active' });

        if (status.state === 'active') {
          const result = await serviceAction(server, 'restart');
          if (!result.ok) throw new Error('Updated ' + server.name + ' to local UDP port ' + tunnel.localPort +
            ' but its automatic restart failed: ' + result.message);
          restartedWorlds.push({ id:server.id, name:server.name, localPort:tunnel.localPort });
        } else {
          pendingRestarts.push({ id:server.id, name:server.name, localPort:tunnel.localPort });
        }
      }
    } catch (error) {
      const rollbackErrors = [];
      for (const entry of [...configChanges].reverse()) {
        try {
          await restoreWorldLocalPort(entry.server, entry.change);
          if (entry.wasActive) {
            const result = await serviceAction(entry.server, 'restart');
            if (!result.ok) rollbackErrors.push(entry.server.name + ': ' + result.message);
          }
        } catch (rollbackError) {
          rollbackErrors.push(entry.server.name + ': ' + rollbackError.message);
        }
      }
      const suffix = rollbackErrors.length ? ' Rollback needs attention: ' + rollbackErrors.join('; ') : ' Previous configuration files were restored.';
      return reply.code(500).send({ error:error.message + '.' + suffix });
    }

    for (const server of servers) {
      const current = getServerNetwork(server.id);
      const next = nextByServer.get(server.id);
      if (next) {
        saveServerNetwork(server.id, {
          ...current, localPort:next.localPort, tunnelName:next.name, publicHostname:next.publicHostname,
          publicIp:next.publicIp, publicPort:next.publicPort, tunnelConfigured:true,
        });
      } else if (previousByServer.has(server.id)) {
        saveServerNetwork(server.id, {
          ...current, tunnelName:null, publicHostname:null, publicIp:null,
          publicPort:null, tunnelConfigured:false, announce:false, announceSendPlayers:false,
        });
      }
    }
    const tunnels = savePlayitTunnels(normalized);
    audit(req.user, '-', 'updated shared Playit tunnel pool and world assignments');
    return { ok:true, tunnels, restartedWorlds, pendingRestarts };
  });
}
