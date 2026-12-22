import { el, add, clear, toast, confirmDialog, timeAgo } from './dom.js';
import { api } from './api.js';

export default {
  id: 'backups', label: 'Backups',
  mount(root, ctx) {
    const serverId = ctx.server.id;
    const canManage = (ctx.permissions || []).includes('backups.manage');
    const list = el('div', { class:'backup-list' });
    const note = el('p', { class:'sub' });
    const create = el('button', { class:'btn primary', type:'button', onclick:createNow }, 'Create backup now');
    const enabled = el('input', { type:'checkbox' });
    const interval = el('select', { class:'field' },
      ...[1,6,12,24,48,72,168,336,720].map(n => el('option',{value:n}, n < 24 ? `Every ${n} hour${n===1?'':'s'}` : n===24?'Daily':n===168?'Weekly':`Every ${n/24} days`)));
    const retention = el('select', { class:'field' }, ...[3,5,7,10,14,20,30,50,100].map(n=>el('option',{value:n},`Keep ${n} automatic backups`)));
    const save = el('button', { class:'btn', type:'button', onclick:savePolicy }, 'Save schedule');
    const schedule = el('section',{class:'backup-schedule setup-card'},
      el('h2',{},'Automatic backups'),
      el('label',{class:'check'},enabled,'Enable scheduled backups'),
      el('label',{class:'setup-field'},el('span',{},'Frequency'),interval),
      el('label',{class:'setup-field'},el('span',{},'Retention (manual and pre-restore backups are never deleted automatically)'),retention),
      save,note);
    create.hidden = !canManage;
    schedule.hidden = !canManage;
    add(root, el('section',{class:'section'},el('h2',{},'World backups'),el('p',{class:'sub'},'Create a compressed snapshot of this server world, download it, or restore a previous snapshot.'),create),
      schedule, el('section',{class:'section'},el('h2',{},'Backup history'),list));

    async function load() {
      try {
        const data = await api(`/servers/${serverId}/backups`);
        enabled.checked = data.policy.enabled;
        interval.value = String(data.policy.intervalHours);
        retention.value = String(data.policy.retention);
        note.textContent = data.policy.lastError ? `Last scheduled backup failed: ${data.policy.lastError}` : data.policy.lastRun ? `Last scheduled backup: ${timeAgo(data.policy.lastRun)}` : 'No scheduled backup has run yet.';
        clear(list);
        if (!data.backups.length) list.append(el('p',{class:'sub'},'No backups yet. Create your first backup above.'));
        for (const item of data.backups) {
          const row = el('article',{class:'backup-row'},
            el('div',{},el('strong',{},new Date(item.createdAt).toLocaleString()),el('p',{class:'sub'},`${formatSize(item.size)} · ${item.protected ? 'kept until you delete it · ' : ''}${item.name}`)),
            el('div',{class:'backup-actions'},
              el('a',{class:'btn small',href:`/api/servers/${serverId}/backups/${encodeURIComponent(item.name)}/download`},'Download'),
              canManage ? el('button',{class:'btn small',type:'button',onclick:()=>restore(item)},'Restore') : null,
              canManage ? el('button',{class:'btn danger small',type:'button',onclick:()=>remove(item)},'Delete') : null));
          list.append(row);
        }
      } catch(error) { toast(error.message,'bad'); }
    }
    async function createNow() {
      create.disabled = true; create.textContent = 'Creating backup…';
      try { const r=await api(`/servers/${serverId}/backups`,{method:'POST',body:{}}); toast(`Backup created: ${formatSize(r.backup.size)}`); await load(); }
      catch(error) { toast(error.message,'bad'); }
      finally { create.disabled=false; create.textContent='Create backup now'; }
    }
    async function savePolicy() {
      save.disabled=true;
      try { await api(`/servers/${serverId}/backups/policy`,{method:'PUT',body:{enabled:enabled.checked,intervalHours:Number(interval.value),retention:Number(retention.value)}}); toast('Backup schedule saved'); await load(); }
      catch(error) { toast(error.message,'bad'); }
      finally { save.disabled=false; }
    }
    async function restore(item) {
      const ok=await confirmDialog({title:'Restore this world backup?',body:'The Luanti server must be stopped. The current world will first be backed up automatically. This replaces the current world files.',confirmLabel:'Restore world',danger:true});
      if(ok===null)return;
      try { const r=await api(`/servers/${serverId}/backups/${encodeURIComponent(item.name)}/restore`,{method:'POST',body:{}}); toast(`World restored. Safety backup: ${r.safetyBackup}`); await load(); }
      catch(error) { toast(error.message,'bad'); }
    }
    async function remove(item) {
      const ok=await confirmDialog({title:'Delete this backup?',body:`This permanently deletes ${item.name}.`,confirmLabel:'Delete backup',danger:true});
      if(ok===null)return;
      try { await api(`/servers/${serverId}/backups/${encodeURIComponent(item.name)}`,{method:'DELETE'}); toast('Backup deleted'); await load(); }
      catch(error) { toast(error.message,'bad'); }
    }
    function formatSize(size) { return size<1048576?`${(size/1024).toFixed(1)} KB`:size<1073741824?`${(size/1048576).toFixed(1)} MB`:`${(size/1073741824).toFixed(2)} GB`; }
    load();
    return { destroy(){} };
  },
};
