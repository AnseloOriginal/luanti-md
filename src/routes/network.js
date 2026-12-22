import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { DATA_DIR, getServer, getServers, getServerNetwork, saveServerNetwork } from '../config.js';
import { readConf } from '../luanti.js';
import { audit } from '../audit.js';

function validHost(value) {
  if (!value) return true;
  if (value.length > 253 || /[\s/:?#@]/.test(value)) return false;
  if (net.isIP(value)) return true;
  return value.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}

function setSetting(lines, key, value) {
  const re = new RegExp('^\\s*' + key + '\\s*=');
  let found = false;
  const out = [];
  for (const line of lines) {
    if (re.test(line) && !line.trimStart().startsWith('#')) {
      if (!found) {
        if (value !== null) out.push(key + ' = ' + value);
        found = true;
      }
    } else out.push(line);
  }
  if (!found && value !== null) out.push(key + ' = ' + value);
  return out;
}

async function writeNetworkConfig(server, value) {
  if (!server.configFile) throw new Error('Configure this server’s Luanti configuration file in Server Settings first.');
  const file = server.configFile;
  let original = '';
  try { original = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let lines = original.split(/\r?\n/);
  lines = setSetting(lines, 'port', String(value.localPort));
  lines = setSetting(lines, 'server_announce', value.announce ? 'true' : 'false');
  lines = setSetting(lines, 'server_announce_send_players', value.announceSendPlayers ? 'true' : 'false');
  lines = setSetting(lines, 'server_address', value.announce ? value.publicHostname : null);
  lines = setSetting(lines, 'server_url', value.serverUrl || null);
  const next = lines.join('\n').replace(/\n+$/, '') + '\n';
  if (next === original) return { changed: false, backup: null };
  await fs.mkdir(path.dirname(file), { recursive: true });
  let backup = null;
  try {
    await fs.access(file);
    const dir = path.join(DATA_DIR, 'backups', server.id);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    backup = path.basename(file) + '.network-' + new Date().toISOString().replace(/[:.]/g, '-') + '.bak';
    await fs.copyFile(file, path.join(dir, backup));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = file + '.luanti-md-tmp';
  await fs.writeFile(temp, next, { mode: 0o600 });
  await fs.rename(temp, file);
  return { changed: true, backup };
}

export default async function networkRoutes(app) {
  app.get('/api/servers/:id/network', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const stored = getServerNetwork(server.id);
    const conf = await readConf(server);
    const localPort = Number(conf.get('port')) || stored.localPort || 30000;
    return {
      ...stored,
      localPort,
      configFile: server.configFile,
      endpoint: stored.publicHostname && stored.publicPort ? stored.publicHostname + ':' + stored.publicPort : null,
      portMatches: Boolean(stored.publicPort && stored.publicPort === localPort),
      announce: conf.has('server_announce') ? conf.get('server_announce') === 'true' : stored.announce,
      announceSendPlayers: conf.has('server_announce_send_players') ? conf.get('server_announce_send_players') === 'true' : stored.announceSendPlayers,
      serverAddress: conf.get('server_address') || null,
    };
  });

  app.put('/api/servers/:id/network', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const body = req.body || {};
    const localPort = Number(body.localPort);
    const publicPort = body.publicPort === '' || body.publicPort == null ? null : Number(body.publicPort);
    const publicHostname = String(body.publicHostname || '').trim().toLowerCase() || null;
    const publicIp = String(body.publicIp || '').trim() || null;
    const tunnelName = String(body.tunnelName || '').trim().slice(0, 100) || null;
    const serverUrl = String(body.serverUrl || '').trim() || null;
    const tunnelConfigured = Boolean(body.tunnelConfigured);
    const announce = Boolean(body.announce);
    const announceSendPlayers = Boolean(body.announceSendPlayers);

    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) return reply.code(400).send({ error: 'Local UDP port must be between 1 and 65535.' });
    if (publicPort !== null && (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535)) return reply.code(400).send({ error: 'Public port must be between 1 and 65535.' });
    if (!validHost(publicHostname)) return reply.code(400).send({ error: 'Enter a valid public hostname or IP address, without a protocol or port.' });
    if (publicIp && net.isIP(publicIp) === 0) return reply.code(400).send({ error: 'Public IP must be a valid IPv4 or IPv6 address.' });
    if (serverUrl) {
      try { const url = new URL(serverUrl); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
      catch { return reply.code(400).send({ error: 'Server website must be a valid http:// or https:// URL.' }); }
    }
    if (tunnelConfigured && (!publicHostname || !publicPort)) return reply.code(400).send({ error: 'A configured tunnel needs its public hostname and public port.' });
    if (announce) {
      if (!tunnelConfigured) return reply.code(400).send({ error: 'Configure the Playit tunnel endpoint before enabling public listing.' });
      if (!publicHostname || net.isIP(publicHostname)) return reply.code(400).send({ error: 'Luanti public listing requires a DNS hostname in server_address, not a raw IP.' });
      if (publicPort !== localPort) return reply.code(400).send({ error: 'Luanti announces its local listening port. Public listing is blocked until the Playit public port matches the local UDP port, to avoid advertising an incorrect endpoint.' });
    }

    for (const other of getServers()) {
      if (other.id === server.id) continue;
      const otherConf = await readConf(other);
      const otherPort = Number(otherConf.get('port')) || getServerNetwork(other.id).localPort || 30000;
      if (otherPort === localPort) return reply.code(409).send({ error: 'UDP port ' + localPort + ' is already assigned to ' + other.name + '. Choose a different local port.' });
    }

    const value = { localPort, publicHostname, publicIp, publicPort, tunnelName, tunnelConfigured, announce, announceSendPlayers: announce && announceSendPlayers, serverUrl };
    try {
      const fileResult = await writeNetworkConfig(server, value);
      const saved = saveServerNetwork(server.id, value);
      audit(req.user, server.id, 'network settings saved');
      return { ok: true, network: saved, restartRequired: true, configChanged: fileResult.changed, backup: fileResult.backup };
    } catch (error) {
      return reply.code(500).send({ error: error.message });
    }
  });
}
