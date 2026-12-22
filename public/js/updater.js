import { el, add, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

function short(sha) { return sha ? sha.slice(0, 10) : 'unknown'; }

export default {
  mount(root) {
    const card = el('section', { class: 'setup-card' });
    const status = el('p', { class: 'sub' }, 'Checking GitHub for updates…');
    const current = el('p', { class: 'sub' });
    const latest = el('p', { class: 'sub' });
    const notes = el('p', { class: 'sub' });
    const backup = el('p', { class: 'sub' }, 'Before updating, the updater backs up the dashboard database and encryption key.');
    const check = el('button', { class: 'btn', type: 'button' }, 'Check again');
    const update = el('button', { class: 'btn primary', type: 'button', disabled: true }, 'Install update');
    let busy = false;

    add(card, el('h2', {}, 'Luanti dashboard software'), status, current, latest, notes,
      el('div', { class: 'controls' }, check, update), backup);
    add(root, card,
      el('p', { class: 'sub' }, 'Updating the dashboard briefly interrupts the dashboard website only. Your Luanti world services and Playit agent are not restarted.'));

    async function refresh() {
      check.disabled = true;
      status.textContent = 'Checking GitHub…';
      update.disabled = true;
      try {
        const info = await api('/update');
        current.textContent = `Installed commit: ${short(info.current)}`;
        latest.textContent = `Latest main commit: ${short(info.latest)}`;
        notes.textContent = info.message;
        status.textContent = info.updateAvailable ? 'An update is available.' : 'You are up to date.';
        update.hidden = !info.updateAvailable;
        update.disabled = !info.updateAvailable || busy;
        if (info.url) notes.append(' ', el('a', { href: info.url, target: '_blank', rel: 'noopener noreferrer' }, 'View commit'));
      } catch (error) {
        status.textContent = error.message;
        update.hidden = true;
      } finally {
        check.disabled = false;
      }
    }

    check.addEventListener('click', refresh);
    update.addEventListener('click', async () => {
      if (busy) return;
      const ok = await confirmDialog({
        title: 'Install dashboard update?',
        body: 'The dashboard will be unavailable briefly while it updates. A backup is created first. Luanti worlds and Playit will keep running.',
        confirmLabel: 'Install update',
      });
      if (ok === null) return;
      busy = true;
      update.disabled = true;
      check.disabled = true;
      status.textContent = 'Starting updater… Keep this page open; it will reconnect after the dashboard restarts.';
      try {
        const result = await api('/update', { method: 'POST', body: {} });
        status.textContent = result.message || 'Update started. Waiting for the dashboard to restart…';
        let attempts = 0;
        const reconnect = async () => {
          attempts += 1;
          try {
            await api('/session');
            await refresh();
            busy = false;
          } catch {
            if (attempts < 45) setTimeout(reconnect, 2000);
            else {
              status.textContent = 'The dashboard has not reconnected yet. Check the updater service logs if it remains unavailable.';
              busy = false;
              check.disabled = false;
            }
          }
        };
        setTimeout(reconnect, 2500);
      } catch (error) {
        status.textContent = error.message;
        busy = false;
        check.disabled = false;
        update.disabled = false;
      }
    });

    refresh();
    return { destroy() {} };
  },
};
