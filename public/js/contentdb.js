import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'contentdb',
  label: 'ContentDB',
  mount(root, ctx) {
    const id = ctx.server.id;
    const readOnly = !(ctx.permissions || []).includes('mods.manage');
    const search = el('input', { class: 'field', type: 'search', placeholder: 'Search Luanti mods…', maxlength: 100 });
    const btn = el('button', { class: 'btn primary', type: 'button', onclick: run }, 'Search');
    const results = el('div', { class: 'file-list' });
    const installed = el('div', { class: 'file-list' });
    const msg = el('p', { class: 'sub' });
    add(root,
      el('h2', {}, 'ContentDB mods'),
      el('p', { class: 'sub' }, 'Install mods and their required dependencies, update ContentDB-managed mods, or remove installed mods. Stop the server before changing mods.'),
      el('div', { class: 'log-bar' }, search, btn), msg,
      el('h3', {}, 'Search results'), results,
      el('h3', {}, 'Installed mods'), installed,
    );

    async function load() {
      clear(installed);
      try {
        const data = await api('/servers/' + id + '/mods');
        if (!data.mods.length) add(installed, el('p', { class: 'sub' }, 'No mod folders found.'));
        for (const mod of data.mods) {
          const details = el('div', {},
            el('strong', {}, mod.title),
            el('p', { class: 'sub' }, mod.name + (mod.author ? ' · ' + mod.author : '')),
            el('p', { class: 'sub' }, mod.tracked
              ? 'ContentDB release ' + mod.release + (mod.updateRelease ? ' · Update available: ' + mod.updateRelease : ' · Up to date')
              : 'Not tracked by ContentDB. Reinstall from ContentDB to enable managed updates.'),
          );
          const actions = el('div', { class: 'log-bar' });
          if (!readOnly && mod.updateRelease) {
            const update = el('button', { class: 'btn small primary', type: 'button' }, 'Update');
            update.addEventListener('click', () => updateMod(mod, update));
            add(actions, update);
          }
          if (!readOnly) {
            const remove = el('button', { class: 'btn small', type: 'button' }, 'Remove');
            remove.addEventListener('click', () => removeMod(mod, remove));
            add(actions, remove);
          }
          add(installed, el('div', { class: 'file-row' }, details, actions));
        }
      } catch (error) {
        add(installed, el('p', { class: 'error' }, error.message));
      }
    }

    async function run() {
      const query = search.value.trim();
      if (!query) return;
      clear(results);
      msg.textContent = 'Searching ContentDB…';
      btn.disabled = true;
      try {
        const data = await api('/servers/' + id + '/contentdb/search?q=' + encodeURIComponent(query));
        msg.textContent = data.packages.length ? data.packages.length + ' package(s) found.' : 'No matching mods.';
        for (const pkg of data.packages) {
          const action = readOnly ? null : el('button', { class: 'btn small', type: 'button' }, 'Install');
          if (action) action.addEventListener('click', () => install(pkg, action));
          add(results, el('div', { class: 'file-row' },
            el('div', {},
              el('strong', {}, pkg.title),
              el('p', { class: 'sub' }, pkg.description),
              el('span', { class: 'sub' }, pkg.author + '/' + pkg.name),
            ), action,
          ));
        }
      } catch (error) {
        msg.textContent = error.message;
      } finally {
        btn.disabled = false;
      }
    }

    async function install(pkg, button) {
      const yes = await confirmDialog({
        title: 'Install ' + pkg.title + '?',
        body: 'Install ' + pkg.author + '/' + pkg.name + ' and any missing hard dependencies? The server must be stopped. Existing mod folders will not be overwritten.',
        confirmLabel: 'Install',
      });
      if (yes === null) return;
      button.disabled = true;
      try {
        const result = await api('/servers/' + id + '/contentdb/install', {
          method: 'POST', body: { author: pkg.author, name: pkg.name, release: pkg.release },
        });
        toast('Installed ' + result.installed.length + ' package(s), including dependencies.');
        await load();
      } catch (error) {
        toast(error.message, 'bad');
      } finally {
        button.disabled = false;
      }
    }

    async function updateMod(mod, button) {
      const yes = await confirmDialog({
        title: 'Update ' + mod.title + '?',
        body: 'The server must be stopped. The current mod folder will be replaced only after the new release has been downloaded and validated.',
        confirmLabel: 'Update',
      });
      if (yes === null) return;
      button.disabled = true;
      try {
        const result = await api('/servers/' + id + '/mods/' + encodeURIComponent(mod.name) + '/update', { method: 'POST', body: {} });
        toast(result.updated ? 'Updated ' + mod.name + ' to release ' + result.release : mod.name + ' is already up to date.');
        await load();
      } catch (error) {
        toast(error.message, 'bad');
      } finally {
        button.disabled = false;
      }
    }

    async function removeMod(mod, button) {
      const yes = await confirmDialog({
        title: 'Remove ' + mod.title + '?',
        body: 'The dashboard will move this mod into a hidden recovery folder inside the mods directory. Removal is blocked if another installed mod declares it as a hard dependency. The server must be stopped.',
        confirmLabel: 'Remove mod',
      });
      if (yes === null) return;
      button.disabled = true;
      try {
        await api('/servers/' + id + '/mods/' + encodeURIComponent(mod.name), { method: 'DELETE' });
        toast('Removed ' + mod.name + '. A recovery copy was kept.');
        await load();
      } catch (error) {
        toast(error.message, 'bad');
      } finally {
        button.disabled = false;
      }
    }

    search.addEventListener('keydown', event => { if (event.key === 'Enter') run(); });
    load();
    return { destroy() {} };
  },
};
