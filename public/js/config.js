import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

// Unsaved edits survive switching tabs within the page (not a reload).
const drafts = new Map();

export default {
  id: 'config',
  label: 'Settings',
  mount(root, ctx) {
    const id = ctx.server.id;
    const readOnly = !(ctx.permissions || []).includes('config.write');
    let loaded = null; // { path, content, mtime, writable }
    let destroyed = false;

    const area = el('textarea', { class: 'editor', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Server configuration file', rows: 24 });
    const info = el('p', { class: 'sub' });
    const dirty = el('span', { class: 'log-state' });
    const notes = el('div');
    const saveBtn = el('button', { class: 'btn primary', type: 'button', onclick: () => save(false) }, 'Save');
    const restartBtn = el('button', { class: 'btn', type: 'button', onclick: () => save(true) }, 'Save and restart');
    const revertBtn = el('button', { class: 'btn', type: 'button', onclick: revert }, 'Discard changes');

    saveBtn.hidden = restartBtn.hidden = revertBtn.hidden = readOnly;
    area.readOnly = readOnly;
    const isDirty = () => loaded && area.value !== loaded.content;

    function refreshState() {
      const d = isDirty();
      dirty.textContent = d ? 'Unsaved changes' : '';
      const canWrite = loaded && loaded.writable;
      saveBtn.disabled = !d || !canWrite;
      restartBtn.disabled = !d || !canWrite || !(ctx.getStatus() && ctx.getStatus().managed);
      revertBtn.disabled = !d;
      if (d) drafts.set(id, { content: area.value, mtime: loaded.mtime });
      else drafts.delete(id);
    }

    async function load() {
      try {
        loaded = await api(`/servers/${id}/config`);
      } catch (e) {
        clear(notes);
        add(notes, el('p', { class: 'notice bad' }, e.message));
        return;
      }
      if (destroyed) return;
      const draft = drafts.get(id);
      area.value = draft && draft.mtime === loaded.mtime ? draft.content : loaded.content;
      area.disabled = false;
      info.textContent = loaded.missing ? `${loaded.path} does not exist yet. Saving will create it.` : loaded.path;
      clear(notes);
      if (!loaded.writable) add(notes, el('p', { class: 'notice' }, 'This file is read-only for the dashboard user, so changes cannot be saved. Give that user write access to the file.'));
      refreshState();
    }

    async function save(restart) {
      if (restart) {
        const ok = await confirmDialog({ title: 'Save and restart the server?', body: 'Players will be disconnected while the server restarts.', confirmLabel: 'Save and restart', danger: true });
        if (ok === null) return;
      }
      saveBtn.disabled = restartBtn.disabled = true;
      try {
        const res = await api(`/servers/${id}/config`, { method: 'PUT', body: { content: area.value, mtime: loaded.mtime } });
        loaded = { ...loaded, content: area.value.endsWith('\n') || !area.value ? area.value : `${area.value}\n`, mtime: res.mtime, missing: false };
        area.value = loaded.content;
        info.textContent = loaded.path;
        clear(notes);
        if (res.warnings.length) {
          add(notes, el('div', { class: 'notice' }, el('strong', {}, 'Saved, but check these lines:'), el('ul', {}, res.warnings.map((w) => el('li', {}, w)))));
        }
        toast('Settings saved');
        if (restart) {
          await api(`/servers/${id}/action`, { method: 'POST', body: { action: 'restart' } });
          toast('Restarting server');
          ctx.refresh();
        } else if (ctx.getStatus() && ctx.getStatus().service.state === 'active') {
          add(notes, el('p', { class: 'sub' }, 'Most settings apply after the next restart.'));
        }
      } catch (e) {
        toast(e.message, 'bad');
      }
      refreshState();
    }

    function revert() {
      area.value = loaded.content;
      refreshState();
    }

    area.disabled = true;
    area.addEventListener('input', refreshState);
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (!saveBtn.disabled) save(false);
      }
    });

    add(root, el('div', { class: 'log-bar' }, saveBtn, restartBtn, revertBtn, dirty), info, notes, area);
    load();

    return {
      update: refreshState,
      destroy() {
        destroyed = true;
      },
    };
  },
};
