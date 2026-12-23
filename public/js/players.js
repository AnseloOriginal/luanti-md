import { el, add, clear, toast, confirmDialog, formatDuration, timeAgo } from './dom.js';
import { api } from './api.js';

const SHOW_LIMIT = 200;

function table(headers, rows, emptyText) {
  if (!rows.length) return el('p', { class: 'sub' }, emptyText);
  return el(
    'div',
    { class: 'table-wrap' },
    el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, headers.map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows)),
  );
}

export default {
  id: 'players',
  label: 'Players',
  mount(root, ctx) {
    const id = ctx.server.id;
    const readOnly = !(ctx.permissions || []).includes('players.manage');
    const canManageMods = (ctx.permissions || []).includes('*') || (ctx.permissions || []).includes('mods.manage');
    let bridgeStatus = null;
    let bridgeBusy = false;
    let data = null;
    let timer = null;
    let search = '';
    let destroyed = false;

    const body = el('div');
    root.append(body);

    async function act(path, payload, doneText, delay = 1800) {
      try {
        await api(`/servers/${id}${path}`, { method: 'POST', body: payload });
        toast(doneText);
        setTimeout(load, delay); // the mod applies commands every ~2 seconds
      } catch (e) {
        toast(e.message, 'bad');
      }
    }

    async function kick(p) {
      const reason = await confirmDialog({ title: `Kick ${p.name}?`, body: 'They can rejoin right away. The reason is shown to them.', confirmLabel: 'Kick player', danger: true, input: { label: 'Reason', placeholder: 'Reason (optional)', maxlength: 200 } });
      if (reason === null) return;
      act(`/players/${encodeURIComponent(p.name)}/kick`, { reason }, `Kicked ${p.name}`);
    }

    async function ban(p) {
      const reason = await confirmDialog({
        title: `Ban ${p.name}?`,
        body: 'They are removed now and cannot rejoin until you unban them. The ban is by player name, so other players on the same connection are not affected.',
        confirmLabel: 'Ban player',
        danger: true,
        input: { label: 'Reason', placeholder: 'Reason (optional)', maxlength: 200 },
      });
      if (reason === null) return;
      act(`/players/${encodeURIComponent(p.name)}/ban`, { reason }, `Banned ${p.name}`);
    }

    async function unban(entry) {
      const target = entry.name || entry.ip;
      const ok = await confirmDialog({ title: `Unban ${target}?`, confirmLabel: 'Unban' });
      if (ok === null) return;
      act('/unban', { target }, `Unbanned ${target}`);
    }

    const msgInput = el('input', { class: 'field', type: 'text', maxlength: 300, placeholder: 'Message to everyone in chat', 'aria-label': 'Broadcast message' });
    const sayForm = el(
      'form',
      {
        class: 'inline-form',
        onsubmit: (e) => {
          e.preventDefault();
          const message = msgInput.value.trim();
          if (!message) return;
          msgInput.value = '';
          act('/say', { message }, 'Message sent', 0);
        },
      },
      msgInput,
      el('button', { class: 'btn primary', type: 'submit' }, 'Send message'),
    );

    sayForm.hidden = readOnly;

    const searchInput = el('input', { class: 'field search', type: 'search', placeholder: 'Search players', 'aria-label': 'Search all players' });
    const registeredBox = el('div');
    searchInput.addEventListener('input', () => {
      search = searchInput.value.trim().toLowerCase();
      renderRegistered();
    });

    function renderRegistered() {
      clear(registeredBox);
      if (!data) return;
      if (data.registeredError) {
        registeredBox.append(el('p', { class: 'notice bad' }, data.registeredError));
        return;
      }
      const online = new Set(data.online.map((p) => p.name));
      const banned = new Set(data.blocked.map((b) => b.name.toLowerCase()));
      const matching = data.registered.filter((p) => !search || p.name.toLowerCase().includes(search));
      const rows = matching.slice(0, SHOW_LIMIT).map((p) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, p.name),
          el('td', {}, online.has(p.name) ? 'Online now' : timeAgo(p.lastLogin)),
          el('td', { class: 'privs' }, p.privs.length ? p.privs.join(', ') : 'None'),
          el(
            'td',
            { class: 'row-actions' },
            banned.has(p.name.toLowerCase())
              ? el('span', { class: 'sub' }, 'Banned')
              : !readOnly && data.live
                ? el('button', { class: 'btn small danger', type: 'button', onclick: () => ban(p) }, 'Ban')
                : null,
          ),
        ),
      );
      add(
        registeredBox,
        table(['Player', 'Last seen', 'Privileges', ''], rows, search ? 'No players match that search.' : 'No players have joined this world yet.'),
        matching.length > SHOW_LIMIT ? el('p', { class: 'sub' }, `Showing ${SHOW_LIMIT} of ${matching.length}. Search to narrow the list.`) : null,
      );
    }

    async function refreshBridge() {
      try { bridgeStatus = await api(`/servers/${id}/dashboard-bridge`); }
      catch (error) { bridgeStatus = { error: error.message }; }
    }

    async function manageBridge(action) {
      const verb = action === 'install' ? 'Install' : 'Update';
      const ok = await confirmDialog({
        title: verb + ' dashboard_bridge?',
        body: 'The Luanti server must be stopped. The bundled mod will be copied into this server’s configured mods directory and enabled in world.mt. Existing files are backed up before an update.',
        confirmLabel: verb,
      });
      if (ok === null) return;
      bridgeBusy = true;
      render();
      try {
        const result = await api(`/servers/${id}/dashboard-bridge`, { method: 'POST', body: { action } });
        toast(action === 'install' ? 'dashboard_bridge installed and enabled.' : 'dashboard_bridge updated and enabled.');
        if (result.backup) toast('Previous version backed up as ' + result.backup);
      } catch (error) {
        toast(error.message, 'bad');
      } finally {
        bridgeBusy = false;
        await refreshBridge();
        render();
      }
    }

    function bridgeSection() {
      const section = el('section', { class: 'section' },
        el('h2', {}, 'Dashboard live-player bridge'),
        el('p', { class: 'sub' }, bridgeStatus?.error
          ? 'Could not inspect the mod: ' + bridgeStatus.error
          : bridgeStatus?.installed
            ? (bridgeStatus.enabled ? 'Installed and enabled in this world.' : 'Installed, but not enabled in world.mt.') + (bridgeStatus.version ? ' Version: ' + bridgeStatus.version + '.' : '')
            : 'Not installed. Install the bundled mod to enable live player data and player actions.'),
      );
      if (canManageMods && bridgeStatus && !bridgeStatus.error) {
        section.append(el('button', {
          class: 'btn primary',
          type: 'button',
          disabled: bridgeBusy,
          onclick: () => manageBridge(bridgeStatus.installed ? 'update' : 'install'),
        }, bridgeBusy ? 'Working…' : bridgeStatus.installed ? 'Update dashboard_bridge' : 'Install dashboard_bridge'));
      } else if (!canManageMods) {
        section.append(el('p', { class: 'sub' }, 'A Mod Manager, Administrator or Owner can install or update this mod.'));
      }
      if (bridgeStatus?.error) section.append(el('p', { class: 'sub' }, 'Check that a mods directory is configured and accessible.'));
      return section;
    }

    function render() {
      clear(body);
      if (!data) return;
      const online = data.online;
      const onlineRows = online.map((p) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, p.name),
          el('td', {}, p.hp != null ? `${p.hp} HP` : ''),
          el('td', {}, p.pos ? `${p.pos.x}, ${p.pos.y}, ${p.pos.z}` : ''),
          el('td', {}, typeof p.rtt === 'number' ? `${Math.round(p.rtt * 1000)} ms` : ''),
          el('td', {}, typeof p.connected === 'number' ? formatDuration(Math.round(p.connected)) : ''),
          el('td', {}, p.address || ''),
          el('td', { class: 'row-actions' }, readOnly ? null : el('button', { class: 'btn small', type: 'button', onclick: () => kick(p) }, 'Kick'), readOnly ? null : el('button', { class: 'btn small danger', type: 'button', onclick: () => ban(p) }, 'Ban')),
        ),
      );

      const bannedRows = [
        ...data.blocked.map((b) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row' }, b.name),
            el('td', {}, b.reason || 'No reason given'),
            el('td', {}, b.time ? timeAgo(new Date(b.time * 1000).toISOString()) : ''),
            el('td', { class: 'row-actions' }, readOnly ? null : el('button', { class: 'btn small', type: 'button', onclick: () => unban(b) }, 'Unban')),
          ),
        ),
        ...data.bans.map((b) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row' }, b.name || b.ip),
            el('td', {}, `Old IP ban${b.ip ? ` (${b.ip})` : ''}`),
            el('td', {}, ''),
            el('td', { class: 'row-actions' }, readOnly ? null : el('button', { class: 'btn small', type: 'button', onclick: () => unban(b) }, 'Unban')),
          ),
        ),
      ];

      add(
        body,
        !data.live ? el('p', { class: 'notice' }, 'Live player data is unavailable. Start the server with the dashboard_bridge mod enabled to see who is online and to kick, ban or message players.') : null,
        bridgeSection(),
        el('section', { class: 'section' }, el('h2', {}, `Online now (${online.length})`), table(['Player', 'Health', 'Position', 'Ping', 'Connected', 'Address', ''], onlineRows, data.live ? 'Nobody is online.' : '')),
        el('section', { class: 'section' }, el('h2', {}, 'Message everyone'), el('p', { class: 'sub' }, 'Appears in chat as [Server].'), sayForm),
        el(
          'section',
          { class: 'section' },
          el('h2', {}, `Banned (${bannedRows.length})`),
          table(['Player', 'Reason', 'Banned', ''], bannedRows, 'Nobody is banned.'),
        ),
        el('section', { class: 'section' }, el('h2', {}, `All players (${data.registered.length})`), searchInput, registeredBox),
      );
      renderRegistered();
    }

    async function load() {
      if (destroyed) return;
      try {
        data = await api(`/servers/${id}/players`);
        await refreshBridge();
        const keepFocus = document.activeElement === searchInput;
        if (!keepFocus && !body.contains(document.activeElement)) render();
        else if (body.contains(document.activeElement)) {
          // Avoid rebuilding while the user types: refresh only the parts that do not hold focus.
          renderRegistered();
        }
      } catch (e) {
        if (e.status !== 401) toast(e.message, 'bad');
      }
    }

    load();
    timer = setInterval(() => { if (!document.hidden) load(); }, 5000);

    return {
      update() {},
      destroy() {
        destroyed = true;
        clearInterval(timer);
      },
    };
  },
};
