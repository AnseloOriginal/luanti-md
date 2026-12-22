import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'network',
  label: 'Networking',
  mount(root, ctx) {
    const id = ctx.server.id;
    const canWrite = (ctx.permissions || []).includes('*') || (ctx.permissions || []).includes('config.write');
    const note = el('div');
    const form = el('div', { class: 'section' });
    const localPort = el('input', { class: 'field', type: 'number', min: 1, max: 65535 });
    const tunnelName = el('input', { class: 'field', maxlength: 100, placeholder: 'e.g. Skyblock Zero' });
    const hostname = el('input', { class: 'field', placeholder: 'your-server.ply.gg' });
    const publicIp = el('input', { class: 'field', placeholder: 'Optional Playit public IP' });
    const publicPort = el('input', { class: 'field', type: 'number', min: 1, max: 65535, placeholder: 'Public UDP port' });
    const website = el('input', { class: 'field', type: 'url', placeholder: 'https://example.com' });
    const tunnelConfigured = el('input', { type: 'checkbox' });
    const announce = el('input', { type: 'checkbox' });
    const sendPlayers = el('input', { type: 'checkbox' });
    const save = el('button', { class: 'btn primary', type: 'button', onclick: saveNetwork }, 'Save networking settings');
    const restart = el('button', { class: 'btn', type: 'button', onclick: restartServer }, 'Save and restart');
    const refresh = el('button', { class: 'btn', type: 'button', onclick: load }, 'Reload');
    const endpoint = el('p', { class: 'notice' });
    const inputs = [localPort,tunnelName,hostname,publicIp,publicPort,website,tunnelConfigured,announce,sendPlayers];
    if (!canWrite) { for (const input of inputs) input.disabled = true; save.hidden = restart.hidden = true; }
    const field = (label, input, help) => el('div', { class: 'field-wrap' },
      el('label', { class: 'lbl' }, label), input, help ? el('p', { class: 'sub' }, help) : null);
    const check = (label, input, help) => el('label', { class: 'check-row' }, input, el('span', {}, label, help ? el('small', { class: 'sub' }, help) : null));
    add(form,
      el('h3', {}, 'Local Luanti UDP port'),
      field('Listening port', localPort, 'Luanti uses UDP. The default is 30000; use a different port for each server on this machine.'),
      el('h3', {}, 'Playit tunnel record'),
      el('p', { class: 'sub' }, 'Create the tunnel in your Playit account first, choosing Custom UDP (available on the free plan). Point its local/origin address to 127.0.0.1 and its local port to the listening port above. For discoverability, set the Luanti local port to the same number as the public port assigned by Playit, then use that same local port in the tunnel origin. Then record the public endpoint here.'),
      el('p', { class: 'notice' }, 'Playit Free includes 4 UDP ports and up to 2 agents. This dashboard does not require Premium, regional tunnels, custom domains or TCP. If you have used all four UDP ports, Playit will require you to free one or upgrade.'),
      field('Tunnel name', tunnelName),
      field('Public hostname', hostname, 'Copy the hostname from your Playit tunnel. Enter hostname only, without https:// or port.'),
      field('Public IP address', publicIp, 'Optional. This is the Playit endpoint IP, not your server machine’s WAN IP.'),
      field('Public UDP port', publicPort),
      check('A Playit UDP tunnel has been created for this server', tunnelConfigured),
      el('h3', {}, 'Luanti server-list discoverability'),
      check('Announce this server on the public Luanti server list', announce, 'Independent from Playit connectivity. Disabling listing does not disable direct connections.'),
      check('Publish player names in the server list', sendPlayers, 'Off by default. When off, Luanti publishes player count rather than player names.'),
      field('Server website (optional)', website, 'Must be a full http:// or https:// URL.'),
      el('p', { class: 'sub' }, 'Luanti currently announces its local UDP port. To avoid publishing an incorrect address, this dashboard only enables public listing when the Playit public port matches the local Luanti port and a DNS hostname is configured.'),
      endpoint,
      el('div', { class: 'actions' }, save, restart, refresh),
    );
    add(root,
      el('h2', {}, 'Networking'),
      el('p', { class: 'sub' }, 'Manage this server’s UDP port, Playit endpoint record and public listing settings. The Playit agent itself is shared and is never stopped when this server stops.'),
      note, form,
      el('p', { class: 'sub' }, 'Need to create or edit a tunnel? Open ', el('a', { href: 'https://playit.gg/account/tunnels', target: '_blank', rel: 'noopener noreferrer' }, 'the Playit tunnels dashboard'), '.'),
    );

    async function load() {
      save.disabled = restart.disabled = true;
      try {
        const data = await api('/servers/' + id + '/network');
        localPort.value = data.localPort || 30000;
        tunnelName.value = data.tunnelName || '';
        hostname.value = data.publicHostname || '';
        publicIp.value = data.publicIp || '';
        publicPort.value = data.publicPort || '';
        website.value = data.serverUrl || '';
        tunnelConfigured.checked = Boolean(data.tunnelConfigured);
        announce.checked = Boolean(data.announce);
        sendPlayers.checked = Boolean(data.announceSendPlayers);
        endpoint.textContent = data.endpoint
          ? 'Player connection address: ' + data.endpoint + (data.publicIp ? ' · Public IP: ' + data.publicIp : '') + (data.portMatches ? ' · public and local ports match' : ' · public/local port mismatch')
          : 'No public endpoint recorded yet.';
        if (!data.configFile) note.textContent = 'This server has no Luanti configuration file configured. Add its config file in Server Settings before saving network settings.';
        else note.textContent = 'Configuration file: ' + data.configFile;
        save.disabled = restart.disabled = !canWrite;
      } catch (error) { note.textContent = error.message; }
    }

    function payload() {
      return {
        localPort: localPort.value, tunnelName: tunnelName.value, publicHostname: hostname.value,
        publicIp: publicIp.value, publicPort: publicPort.value, serverUrl: website.value,
        tunnelConfigured: tunnelConfigured.checked, announce: announce.checked,
        announceSendPlayers: sendPlayers.checked,
      };
    }

    async function saveNetwork(shouldRestart = false) {
      save.disabled = restart.disabled = true;
      try {
        const result = await api('/servers/' + id + '/network', { method: 'PUT', body: payload() });
        toast('Networking settings saved' + (result.backup ? ' · previous config backed up' : ''));
        note.textContent = result.restartRequired ? 'Saved. Restart this Luanti server for the new port and announce settings to take effect.' : 'Saved.';
        await load();
        if (shouldRestart) {
          const ok = await confirmDialog({ title: 'Restart this Luanti server?', body: 'Players will be disconnected. The server will restart with its new UDP and discoverability settings.', confirmLabel: 'Restart server', danger: true });
          if (ok === null) return;
          await api('/servers/' + id + '/action', { method: 'POST', body: { action: 'restart' } });
          toast('Server restart requested');
          ctx.refresh();
        }
      } catch (error) { toast(error.message, 'bad'); }
      finally { save.disabled = restart.disabled = false; }
    }
    async function restartServer() { await saveNetwork(true); }

    load();
    return { destroy() {} };
  },
};
