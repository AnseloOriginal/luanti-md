import { el, add, clear, formatDuration } from './dom.js';
import { api } from './api.js';

export default {
  mount(root) {
    const body = el('div');
    const refreshButton = el('button', { class:'btn', type:'button', onclick:refresh }, 'Refresh status');
    add(root,
      el('p', { class:'sub' }, 'The Playit agent is shared infrastructure. It stays running independently of individual Luanti worlds.'),
      refreshButton, body,
    );

    async function refresh() {
      refreshButton.disabled = true;
      clear(body);
      add(body, el('p', { class:'notice' }, 'Checking the shared agent and tunnel assignments…'));
      try {
        const [result, pool] = await Promise.all([api('/playit/status'), api('/networking')]);
        const svc = result.service || {};
        const agent = result.agent || {};
        clear(body);
        const facts = el('dl', { class:'facts' },
          el('dt', {}, 'Systemd service'), el('dd', {}, svc.installed ? svc.unit : 'Not found'),
          el('dt', {}, 'Service state'), el('dd', {}, (svc.state || 'unknown') + (svc.subState ? ' (' + svc.subState + ')' : '')),
          el('dt', {}, 'Enabled at startup'), el('dd', {}, svc.enabled ? 'Yes' : 'No'),
          el('dt', {}, 'Agent process'), el('dd', {}, String(agent.pid || svc.pid || 'Unknown')),
          el('dt', {}, 'Agent version'), el('dd', {}, agent.version || 'Unavailable'),
          el('dt', {}, 'Agent uptime'), el('dd', {}, agent.available ? formatDuration(agent.uptimeSecs) : 'Unavailable'),
          el('dt', {}, 'Agent phase'), el('dd', {}, agent.phase || 'Unavailable'),
        );
        const tunnelCards = (pool.tunnels || []).map(tunnel => el('section', { class:'section tunnel-slot' },
          el('div', { class:'tunnel-slot-head' }, el('h2', {}, 'Tunnel ' + tunnel.slot),
            el('span', { class:'chip ' + ('state-unknown') }, tunnel.configured ? 'Configured' : 'Empty')),
          el('dl', { class:'facts' },
            el('dt', {}, 'Assignment'), el('dd', {}, tunnel.serverName || 'Unassigned'),
            el('dt', {}, 'Local/origin UDP port'), el('dd', {}, tunnel.localPort ? String(tunnel.localPort) : 'Not recorded'),
            el('dt', {}, 'Public endpoint'), el('dd', {}, tunnel.publicHostname ? tunnel.publicHostname + ':' + tunnel.publicPort : 'Not configured'),
            el('dt', {}, 'Public IP'), el('dd', {}, tunnel.publicIp || 'Not recorded'),
            el('dt', {}, 'Tunnel name'), el('dd', {}, tunnel.name || '—'),
          ),
        ));
        add(body,
          el('section', { class:'section' }, el('h2', {}, 'Shared agent'), facts),
          agent.available
            ? el('p', { class:agent.lastError ? 'notice bad' : 'notice' }, agent.lastError ? 'Last agent error: ' + agent.lastError : 'The local Playit status interface is responding. This confirms the agent, not the reachability of each public tunnel.')
            : el('div', { class:'notice' },
              el('strong', {}, 'Local IPC access unavailable'),
              el('p', {}, agent.error || 'The dashboard could not read the Playit agent socket.'),
              el('p', {}, 'If the dashboard runs as ansel, add this to its systemd service override:'),
              el('pre', {}, '[Service]\nSupplementaryGroups=playit'),
              el('p', {}, 'Then run: sudo systemctl daemon-reload && sudo systemctl restart luanti-dashboard.service'),
            ),
          el('section', { class:'section' }, el('h2', {}, 'Tunnel pool'), el('p', { class:'sub' }, 'These are saved tunnel records and assignments. Per-tunnel live connectivity is not currently exposed by the verified local agent interface.'), ...tunnelCards),
        );
      } catch (error) {
        clear(body);
        add(body, el('p', { class:'notice bad' }, error.message));
      } finally { refreshButton.disabled = false; }
    }
    refresh();
    return { destroy() {} };
  },
};
