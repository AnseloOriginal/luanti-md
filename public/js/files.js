import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'files', label: 'Files',
  mount(root, ctx) {
    const serverId = ctx.server.id;
    let current = '', opened = null, area = 'world';
    const crumb = el('div', { class: 'sub' });
    const list = el('div', { class: 'file-list' });
    const editor = el('textarea', { class: 'editor', spellcheck: 'false', rows: 18, hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', hidden: true, onclick: saveFile }, 'Save file');
    const upload = el('input', { type: 'file', multiple: true, hidden: true, onchange: uploadFiles });\n    const folderUpload = el('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, onchange: uploadFiles });
    const areaSelect = el('select',{class:'field',onchange:()=>{area=areaSelect.value;current='';load();}},el('option',{value:'world'},'World files'),...(ctx.server.modsDir?[el('option',{value:'mods'},'Server mods')]:[]));
    const uploadBtn = el('button', { class: 'btn', type: 'button', onclick: () => upload.click() }, 'Upload files');\n    const folderUploadBtn = el('button', { class: 'btn', type: 'button', onclick: () => folderUpload.click() }, 'Upload folder');
    const folderBtn = el('button', { class: 'btn', type: 'button', onclick: newFolder }, 'New folder');
    const back = el('button', { class: 'btn', type: 'button', onclick: () => { current = current.split('/').slice(0,-1).join('/'); load(); } }, 'Up one level');
    add(root, el('div', { class: 'log-bar' }, areaSelect, back, folderBtn, uploadBtn, folderUploadBtn, upload, folderUpload, save), crumb, list, editor);

    async function load() {
      opened = null; editor.hidden = true; save.hidden = true; clear(list);
      try {
        const data = await api(`/servers/${serverId}/files?area=${area}&path=${encodeURIComponent(current)}`);
        crumb.textContent = '/' + data.path;
        if (!data.entries.length) add(list, el('p', { class: 'sub' }, 'This directory is empty.'));
        for (const item of data.entries) {
          const row = el('div', { class: 'file-row' },
            el('button', { class: 'linklike', type: 'button', onclick: () => item.type === 'directory' ? (current = [current,item.name].filter(Boolean).join('/'), load()) : openFile(item.name) }, `${item.type === 'directory' ? '📁' : '📄'}  ${item.name}`),
            el('span', { class: 'sub' }, item.type === 'file' ? formatSize(item.size) : 'Folder'),
            el('button', { class: 'btn danger small', type: 'button', onclick: () => remove(item.name) }, 'Delete'));
          add(list, row);
        }
      } catch (e) { toast(e.message, 'bad'); }
    }
    function formatSize(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n/1024).toFixed(1)} KB` : `${(n/1048576).toFixed(1)} MB`; }
    async function openFile(name) {
      try {
        opened = await api(`/servers/${serverId}/files/read?area=${area}&path=${encodeURIComponent([current,name].filter(Boolean).join('/'))}`);
        editor.value = opened.content; editor.hidden = false; save.hidden = false;
      } catch (e) { toast(e.message, 'bad'); }
    }
    async function saveFile() {
      if (!opened) return;
      try { await api(`/servers/${serverId}/files/write`, { method:'PUT', body:{ path:opened.path, content:editor.value, mtime:opened.mtime, area } }); toast('File saved'); opened.mtime = Date.now(); }
      catch (e) { toast(e.message, 'bad'); }
    }
    async function newFolder() {
      const name = await confirmDialog({ title:'Create folder', confirmLabel:'Create', input:{ label:'Folder name', placeholder:'folder-name', maxlength:120 } });
      if (name === null) return;
      try { await api(`/servers/${serverId}/files/mkdir`, { method:'POST', body:{ path:current, name, area } }); load(); }
      catch(e) { toast(e.message,'bad'); }
    }
    async function remove(name) {
      const ok = await confirmDialog({ title:'Delete this item?', body:`This permanently deletes ${name} from the selected directory.`, confirmLabel:'Delete', danger:true });
      if (ok === null) return;
      try { await api(`/servers/${serverId}/files?area=${area}&path=${encodeURIComponent([current,name].filter(Boolean).join('/'))}`, { method:'DELETE' }); load(); }
      catch(e) { toast(e.message,'bad'); }
    }
    async function uploadFiles() {
      for (const file of upload.files) {
        if (file.size > 20 * 1024 * 1024) { toast(`${file.name} exceeds 20 MB`, 'bad'); continue; }
        const relative = file.webkitRelativePath || file.name;
        const parts = relative.split('/').filter(part => part && part !== '.' && part !== '..');
        const name = parts.pop() || file.name;
        let targetParent = current;
        for (const folder of parts) {
          await api(`/servers/${serverId}/files/mkdir`, { method:'POST', body:{ path:targetParent, name:folder, area } });
          targetParent = [targetParent,folder].filter(Boolean).join('/');
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = ''; for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
        try { await api(`/servers/${serverId}/files/upload`, { method:'POST', body:{ path:targetParent, name, data:btoa(binary), area } }); }
        catch(e) { toast(`${file.name}: ${e.message}`, 'bad'); }
      }
      upload.value = ''; load();
    }
    load();
    return { destroy() {} };
  },
};
