import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'files', label: 'Files',
  mount(root, ctx) {
    const serverId = ctx.server.id;
    const readOnly = !(ctx.permissions || []).includes('files.write');
    let current = '', opened = null, area = 'world';
    const crumb = el('div', { class: 'sub' });
    const list = el('div', { class: 'file-list' });
    const editor = el('textarea', { class: 'editor', spellcheck: 'false', rows: 18, hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', hidden: true, onclick: saveFile }, 'Save file');
    const upload = el('input', { type: 'file', multiple: true, hidden: true, onchange: uploadFiles });
    const worldZip = el('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: importWorld });
    const importWorldBtn = el('button', { class: 'btn', type: 'button', onclick: () => worldZip.click() }, 'Import world ZIP');
    const folderUpload = el('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, onchange: uploadFiles });
    const areaSelect = el('select', { class: 'field', onchange: () => { area = areaSelect.value; current = ''; importWorldBtn.hidden = area !== 'library'; load(); } },
      el('option', { value: 'world' }, 'World files'),
      el('option', { value: 'library' }, 'World library / Upload worlds'),
      ...(ctx.server.modsDir ? [el('option', { value: 'mods' }, 'Server mods')] : []));
    const uploadBtn = el('button', { class: 'btn', type: 'button', onclick: () => upload.click() }, 'Upload files');
    const folderUploadBtn = el('button', { class: 'btn', type: 'button', onclick: () => folderUpload.click() }, 'Upload folder');
    const folderBtn = el('button', { class: 'btn', type: 'button', onclick: newFolder }, 'New folder');
    const back = el('button', { class: 'btn', type: 'button', onclick: () => { current = current.split('/').slice(0, -1).join('/'); load(); } }, 'Up one level');
    importWorldBtn.hidden = true; worldZip.hidden = true;
    if (readOnly) { folderBtn.hidden = true; uploadBtn.hidden = true; folderUploadBtn.hidden = true; save.hidden = true; }
    add(root, el('div', { class: 'log-bar' }, areaSelect, back, folderBtn, uploadBtn, folderUploadBtn, importWorldBtn, worldZip, upload, folderUpload, save), crumb, list, editor);

    async function load() {
      opened = null; editor.hidden = true; save.hidden = true; clear(list);
      try {
        const data = await api(`/servers/${serverId}/files?area=${area}&path=${encodeURIComponent(current)}`);
        crumb.textContent = '/' + data.path;
        if (!data.entries.length) add(list, el('p', { class: 'sub' }, 'This directory is empty.'));
        for (const item of data.entries) {
          const row = el('div', { class: 'file-row' },
            el('button', { class: 'linklike', type: 'button', onclick: () => item.type === 'directory' ? (current = [current, item.name].filter(Boolean).join('/'), load()) : openFile(item.name) }, `${item.type === 'directory' ? 'Folder' : 'File'}  ${item.name}`),
            el('span', { class: 'sub' }, item.type === 'file' ? formatSize(item.size) : 'Folder'),
            readOnly ? null : el('button', { class: 'btn danger small', type: 'button', onclick: () => remove(item.name) }, 'Delete'));
          add(list, row);
        }
      } catch (error) { toast(error.message, 'bad'); }
    }

    function formatSize(size) {
      return size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1048576).toFixed(1)} MB`;
    }

    async function openFile(name) {
      try {
        opened = await api(`/servers/${serverId}/files/read?area=${area}&path=${encodeURIComponent([current, name].filter(Boolean).join('/'))}`);
        editor.value = opened.content; editor.readOnly = readOnly; editor.hidden = false; save.hidden = readOnly;
      } catch (error) { toast(error.message, 'bad'); }
    }

    async function saveFile() {
      if (!opened) return;
      try {
        await api(`/servers/${serverId}/files/write`, { method: 'PUT', body: { path: opened.path, content: editor.value, mtime: opened.mtime, area } });
        opened = await api(`/servers/${serverId}/files/read?area=${area}&path=${encodeURIComponent(opened.path)}`);
        editor.value = opened.content;
        toast('File saved');
      } catch (error) { toast(error.message, 'bad'); }
    }

    async function newFolder() {
      const name = await confirmDialog({ title: 'Create folder', confirmLabel: 'Create', input: { label: 'Folder name', placeholder: 'folder-name', maxlength: 120 } });
      if (name === null) return;
      try { await api(`/servers/${serverId}/files/mkdir`, { method: 'POST', body: { path: current, name, area } }); await load(); }
      catch (error) { toast(error.message, 'bad'); }
    }

    async function remove(name) {
      const ok = await confirmDialog({ title: 'Delete this item?', body: `This permanently deletes ${name} from the selected directory.`, confirmLabel: 'Delete', danger: true });
      if (ok === null) return;
      try { await api(`/servers/${serverId}/files?area=${area}&path=${encodeURIComponent([current, name].filter(Boolean).join('/'))}`, { method: 'DELETE' }); await load(); }
      catch (error) { toast(error.message, 'bad'); }
    }

    async function importWorld(event) {
      const input = event.currentTarget;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) { toast('ZIP must be 20 MB or smaller', 'bad'); return; }
      const suggested = file.name.replace(/\\.zip$/i, '').replace(/[^A-Za-z0-9 _.-]/g, '-').slice(0, 64) || 'imported-world';
      const name = await confirmDialog({ title: 'Import Luanti world', body: 'The archive will be extracted into the world library. Existing folders will never be overwritten. Maximum extracted size: 256 MB.', confirmLabel: 'Import world', input: { label: 'World folder name', placeholder: suggested, maxlength: 64 } });
      if (name === null) return;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const result = await api(`/servers/${serverId}/world-import`, { method: 'POST', body: { name, data: btoa(binary) } });
        toast(result.message || 'World imported');
        await load();
      } catch (error) { toast(error.message, 'bad'); }
    }

    async function uploadFiles(event) {
      const input = event.currentTarget;
      for (const file of input.files) {
        try {
          if (file.size > 20 * 1024 * 1024) throw new Error('File exceeds the 20 MB per-file limit');
          const relative = file.webkitRelativePath || file.name;
          const parts = relative.split('/').filter(part => part && part !== '.' && part !== '..');
          const name = parts.pop() || file.name;
          let targetParent = current;
          for (const folder of parts) {
            await api(`/servers/${serverId}/files/mkdir`, { method: 'POST', body: { path: targetParent, name: folder, area } });
            targetParent = [targetParent, folder].filter(Boolean).join('/');
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          await api(`/servers/${serverId}/files/upload`, { method: 'POST', body: { path: targetParent, name, data: btoa(binary), area } });
        } catch (error) { toast(`${file.name}: ${error.message}`, 'bad'); }
      }
      input.value = '';
      await load();
    }

    load();
    return { destroy() {} };
  },
};
