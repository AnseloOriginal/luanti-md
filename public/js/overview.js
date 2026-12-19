import { el, clear, formatDuration } from './dom.js';

const STATE_TEXT = {
  active: 'Running',
  inactive: 'Stopped',
  failed: 'Failed',
  activating: 'Starting',
  deactivating: 'Stopping',
  unknown: 'Unknown',
  unmanaged: 'Not managed',
};
export const stateText = (s) => STATE_TEXT[s] || s;

export default {
  id: 'overview',
  label: 'Overview',
  mount(root, ctx) {
    const body = el('div');
    root.append(body);

    function render(st) {
      clear(body);
      if (!st) return;
      const svc = st.service;
      const online = st.players.length;
      const slots = Math.min(st.settings.maxUsers, 40);

      const hotbar = el('div', { class: 'hotbar', role: 'list', 'aria-label': 'Player slots' });
      for (let i = 0; i < slots; i++) {
        const p = st.players[i];
        const label = p ? p.name : 'Empty slot';
        hotbar.append(
          p && ctx.hasTab('players')
            ? el('button', { class: 'slot full', type: 'button', role: 'listitem', title: p.name, 'aria-label': p.name, onclick: () => ctx.goto('players') }, p.name.slice(0, 2))
            : el('div', { class: `slot ${p ? 'full' : 'empty'}`, role: 'listitem', title: label, 'aria-label': label }, p ? p.name.slice(0, 2) : ''),
        );
      }

      const live = st.bridge.live;
      const maxLag = st.bridge.maxLag;
      const facts = el(
        'dl',
        { class: 'facts' },
        el('dt', {}, 'Status'),
        el('dd', {}, stateText(svc.state) + (svc.sub && !['active', 'inactive'].includes(svc.state) ? ` (${svc.sub})` : '')),
        el('dt', {}, 'Uptime'),
        el('dd', {}, svc.state === 'active' ? formatDuration(svc.uptimeSec) : 'Not running'),
        el('dt', {}, 'Port'),
        el('dd', {}, String(st.settings.port)),
        el('dt', {}, 'Luanti version'),
        el('dd', {}, live && st.bridge.version ? st.bridge.version : 'Unknown'),
        el('dt', {}, 'Game'),
        el('dd', {}, live && st.bridge.game ? st.bridge.game : 'Unknown'),
        el('dt', {}, 'Server lag'),
        el('dd', {}, live && maxLag != null ? `${maxLag.toFixed(2)} s` : 'Unknown'),
      );

      body.append(
        ...[
        svc.error ? el('p', { class: 'notice bad' }, svc.error) : null,
        el(
          'section',
          { class: 'section' },
          el('h2', {}, 'Players online'),
          el('p', { class: 'sub' }, live ? `${online} of ${st.settings.maxUsers} slots in use` : 'Waiting for live data from the server'),
          hotbar,
        ),
        el('section', { class: 'section' }, el('h2', {}, 'Details'), facts),
        svc.state === 'active' && !live
          ? el(
              'section',
              { class: 'section' },
              el(
                'p',
                { class: 'notice' },
                'No live data yet. Install the dashboard_bridge mod from the mod folder of this project into your world to see players, version and lag. The README explains how.',
              ),
            )
          : null,
        ].filter(Boolean),
      );
    }

    render(ctx.getStatus());
    return { update: render, destroy() {} };
  },
};
