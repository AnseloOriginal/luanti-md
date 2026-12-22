import { el, add, clear, formatDuration } from './dom.js';
import { api } from './api.js';

export default {
  id: 'playit',
  label: 'Playit agent',
  mount(root) {
    const body = el('div');
    const refreshButton = el('button', { class: 'btn', type: 'button', onclick: refresh }, 'Refresh status');
    add(root,
      el('h2', {}, 'Playit agent'),
      el('p', { class: 'sub' }, 'The Playit agent is shared infrastructure. It stays running independently of individual Luanti servers.'),
      refreshButton,
      body,
    );

    async function refresh() {
      refreshButton.disabled = true;
      clear(body);
      add(body, el('p', { class: 'notice' }, 'Checking Playit service and local agent…'));
      try {
        const result = await api('/playit/status');
        const svc = result.service || {};
        const agent = result.agent || {};
        clear(body);
        const facts = el('dl', { class: 'facts' },
          el('dt', {}, 'Systemd service'), el('dd', {}, svc.installed ? svc.unit : 'Not found'),
          el('dt', {}, 'Service state'), el('dd', {}, (svc.state || 'unknown') + (svc.subState ? ' (' + svc.subState + ')' : '')),
          el('dt', {}, 'Enabled at startup'), el('dd', {}, svc.enabled ? 'Yes' : 'No'),
          el('dt', {}, 'Agent process'), el('dd', {}, String(agent.pid || svc.pid || 'Unknown')),
          el('dt', {}, 'Agent version'), el('dd', {}, agent.version || 'Unavailable'),
          el('dt', {}, 'Agent uptime'), el('dd', {}, agent.available ? formatDuration(agent.uptimeSecs) : 'Unavailable'),
          el('dt', {}, 'Agent phase'), el('dd', {}, agent.phase || 'Unavailable'),
        );
        add(body,
          el('section', { class: 'section' }, el('h3', {}, 'Agent status'), facts),
          agent.available
            ? el('p', { class: agent.lastError ? 'notice bad' : 'notice' }, agent.lastError ? 'Last agent error: ' + agent.lastError : 'The local Playit status interface is responding.')
            : el('div', { class: 'notice' },
              el('strong', {}, 'Local IPC access unavailable'),
              el('p', {}, agent.error || 'The dashboard could not read the Playit agent socket.'),
              el('p', {}, 'If the dashboard runs as ansel, add this to its systemd service override:'),
              el('pre', {}, '[Service]\nSupplementaryGroups=playit'),
              el('p', {}, 'Then run: sudo systemctl daemon-reload && sudo systemctl restart luanti-dashboard.service'),
            ),
          el('section', { class: 'section' },
            el('h3', {}, 'Tunnel management'),
            el('p', { class: 'sub' }, 'Automatic tunnel listing and creation are not enabled yet. This installed agent has only been verified for status requests; the dashboard will not send unsupported tunnel commands or change your Playit configuration.'),
          ),
        );
      } catch (error) {
        clear(body);
        add(body, el('p', { class: 'notice bad' }, error.message));
      } finally { refreshButton.disabled = false; }
    }

    refresh();
    return { destroy() {} };
  },
};
