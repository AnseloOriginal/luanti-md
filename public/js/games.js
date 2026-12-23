import { el, add, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

const short = value => value ? value.slice(0, 10) : 'not tracked';

export default {
  mount(root) {
    const intro = el('p', { class: 'sub' }, 'Install and update Luanti games from public GitHub repositories. Game files are backed up before replacement; world data is kept separate.');
    const form = el('form', { class: 'setup-card game-source-form' });
    const id = el('input', { class: 'field', required: true, maxlength: 32, value: 'unchie', placeholder: 'unchie', pattern: '[a-z0-9][a-z0-9_-]{0,31}' });
    const name = el('input', { class: 'field', required: true, maxlength: 80, value: 'UN & CHIE', placeholder: 'Game display name' });
    const repository = el('input', { class: 'field', required: true, type: 'url', value: 'https://github.com/AnseloOriginal/UN-CHIE', placeholder: 'https://github.com/owner/game' });
    const branch = el('input', { class: 'field', required: true, value: 'main', maxlength: 120 });
    const formStatus = el('p', { class: 'sub' });
    const field = (label, input, hint) => el('label', { class: 'setup-field' }, el('span', {}, label), input, hint ? el('small', { class: 'sub' }, hint) : null);
    add(form, el('h2', {}, 'Add a GitHub game'), field('Game ID (installation folder)', id, 'Use the folder ID worlds reference in world.mt, for example unchie.'), field('Display name', name), field('GitHub repository', repository), field('Branch', branch), el('button', { class: 'btn primary', type: 'submit' }, 'Add repository'), formStatus);
    const list = el('div', { class: 'game-list' });
    const refresh = el('button', { class: 'btn', type: 'button' }, 'Refresh list');
    add(root, intro, form, el('div', { class: 'section' }, el('div', { class: 'head' }, el('h2', {}, 'Installed and tracked games'), refresh), list));

    async function load() {
      refresh.disabled = true;
      list.replaceChildren(el('p', { class: 'sub' }, 'Loading games…'));
      try {
        const { games } = await api('/games');
        list.replaceChildren();
        if (!games.length) list.append(el('p', { class: 'sub' }, 'No games found. Add a public GitHub repository above.'));
        for (const game of games) {
          const card = el('article', { class: 'game-card' });
          const title = el('h3', {}, game.name || game.id);
          const detail = el('p', { class: 'sub' }, game.id + ' · ' + (game.installed ? 'Installed' : 'Not installed') + (game.unmanaged ? ' · Not GitHub-managed' : ''));
          const source = el('p', { class: 'sub' }, game.repository ? game.repository + ' · branch ' + game.branch : 'No GitHub source configured');
          const version = el('p', { class: 'sub' }, game.commit ? 'Installed commit: ' + short(game.commit) : 'Installed version is not tracked by this updater.');
          const status = el('p', { class: 'sub' });
          const actions = el('div', { class: 'controls' });
          const backupArea = el('div', { class: 'game-backups' });
          if (game.installed) {
            const createForm = el('form', { class: 'world-create-form' });
            const worldName = el('input', { class: 'field', required: true, maxlength: 64, placeholder: 'e.g. Unchie Survival' });
            const port = el('input', { class: 'field', type: 'number', min: 1024, max: 65535, placeholder: 'Automatic port' });
            const createStatus = el('p', { class: 'sub' });
            const create = el('button', { class: 'btn primary small', type: 'submit' }, 'Create world');
            createForm.append(el('strong', {}, 'Create a world with this game'), el('label', { class: 'setup-field' }, el('span', {}, 'World name'), worldName), el('label', { class: 'setup-field' }, el('span', {}, 'Local server port (optional)'), port), create, createStatus);
            createForm.addEventListener('submit', async event => {
              event.preventDefault(); create.disabled = true; createStatus.textContent = 'Creating world and registering its server…';
              try {
                const result = await api('/games/' + encodeURIComponent(game.id) + '/worlds', { method: 'POST', body: { name: worldName.value.trim(), port: port.value || undefined } });
                createStatus.textContent = 'Created and registered. Port ' + result.port + '. Opening the new server…';
                toast('World created successfully');
                location.hash = '#/' + encodeURIComponent(result.server.id) + '/overview';
                setTimeout(() => location.reload(), 250);
              } catch (error) { createStatus.textContent = error.message; create.disabled = false; }
            });
            card.append(createForm);
          }
          if (game.repository) {
            const check = el('button', { class: 'btn small', type: 'button' }, 'Check updates');
            const update = el('button', { class: 'btn primary small', type: 'button', disabled: true }, game.installed ? 'Update game' : 'Install game');
            check.addEventListener('click', async () => {
              check.disabled = true; status.textContent = 'Checking GitHub…'; update.disabled = true;
              try {
                const result = await api('/games/' + encodeURIComponent(game.id) + '/check');
                status.textContent = result.updateAvailable ? 'Update available: ' + short(result.latest) + ' · ' + result.message : 'Up to date at ' + short(result.latest);
                update.hidden = !result.updateAvailable;
                update.disabled = !result.updateAvailable;
                update.dataset.commit = result.latest;
              } catch (error) { status.textContent = error.message; }
              finally { check.disabled = false; }
            });
            update.addEventListener('click', async () => {
              const ok = await confirmDialog({
                title: (game.installed ? 'Update ' : 'Install ') + game.name + '?',
                body: 'All registered Luanti servers using this game must be stopped. The previous game folder is backed up before replacement. Existing worlds and player data are not changed.',
                confirmLabel: game.installed ? 'Update game' : 'Install game',
              });
              if (ok === null) return;
              update.disabled = true; check.disabled = true; status.textContent = 'Downloading, validating and installing game…';
              try {
                const result = await api('/games/' + encodeURIComponent(game.id) + '/update', { method: 'POST', body: {} });
                status.textContent = 'Installed commit ' + short(result.commit) + '. Previous version backup: ' + (result.backupRetained ? 'retained' : 'not needed') + '.';
                toast('Game installed successfully');
                await load();
              } catch (error) { status.textContent = error.message; update.disabled = false; check.disabled = false; }
            });
            actions.append(check, update);
          }
          if (!game.unmanaged && game.repository) {
            const remove = el('button', { class: 'btn small danger', type: 'button' }, 'Remove source');
            remove.addEventListener('click', async () => {
              const ok = await confirmDialog({ title: 'Remove GitHub source?', body: 'This removes update tracking only. Installed game files and worlds will remain untouched.', confirmLabel: 'Remove source', danger: true });
              if (ok === null) return;
              try { await api('/games/' + encodeURIComponent(game.id), { method: 'DELETE' }); toast('GitHub source removed'); await load(); }
              catch (error) { toast(error.message, 'bad'); }
            });
            actions.append(remove);
          }
          if (game.installed && game.repository) {
            const backupTitle = el('strong', {}, 'Previous versions');
            const backupItems = el('div', { class: 'game-backup-list' });
            backupArea.append(backupTitle, backupItems);
            api('/games/' + encodeURIComponent(game.id) + '/backups').then(({ backups }) => {
              if (!backups.length) backupItems.append(el('p', { class: 'sub' }, 'No previous game backups yet.'));
              for (const backup of backups) {
                const restore = el('button', { class: 'btn small', type: 'button' }, 'Restore ' + backup.replace(game.id + '-', ''));
                restore.addEventListener('click', async () => {
                  const ok = await confirmDialog({ title: 'Restore previous game version?', body: 'The current game folder will be retained as another backup. All registered worlds using this game must be stopped.', confirmLabel: 'Restore version', danger: true });
                  if (ok === null) return;
                  restore.disabled = true;
                  try { await api('/games/' + encodeURIComponent(game.id) + '/rollback', { method: 'POST', body: { backup } }); toast('Previous game version restored'); await load(); }
                  catch (error) { toast(error.message, 'bad'); restore.disabled = false; }
                });
                backupItems.append(restore);
              }
            }).catch(error => backupItems.append(el('p', { class: 'sub' }, error.message)));
          }
          card.append(title, detail, source, version, status, actions, backupArea);
          list.append(card);
        }
      } catch (error) { list.replaceChildren(el('p', { class: 'error' }, error.message)); }
      finally { refresh.disabled = false; }
    }
    form.addEventListener('submit', async event => {
      event.preventDefault(); formStatus.textContent = 'Checking repository and saving…';
      try {
        await api('/games', { method: 'POST', body: { id: id.value.trim().toLowerCase(), name: name.value.trim(), repository: repository.value.trim(), branch: branch.value.trim() } });
        form.reset(); branch.value = 'main'; formStatus.textContent = 'GitHub repository added. Check for updates to install it.';
        toast('Game source added'); await load();
      } catch (error) { formStatus.textContent = error.message; }
    });
    refresh.addEventListener('click', load);
    load();
  },
};
