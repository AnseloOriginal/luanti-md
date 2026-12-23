import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'manage',
  label: 'Server settings',
  mount(root, ctx) {
    const note = el('p', { class: 'sub' });
    const form = el('form', { class: 'setup-card' });
    const fields = {
      id: el('input', { class:'field', value:ctx.server.id, disabled:true }),
      name: el('input', { class:'field', required:true, maxlength:80 }),
      worldDir: el('input', { class:'field', required:true }),
      unit: el('input', { class:'field', placeholder:'luanti.service' }),
      systemd: el('select', { class:'field' }, el('option',{value:'system'},'System service'),el('option',{value:'user'},'User service')),
      modsDir: el('input', { class:'field', placeholder:'/path/to/server/mods' }),
      configFile: el('input', { class:'field', placeholder:'/path/to/luanti.conf' }),
      logFile: el('input', { class:'field', placeholder:'/path/to/debug.txt' }),
    };
    const field=(label,input)=>el('label',{class:'setup-field'},el('span',{},label),input);
    const save=el('button',{class:'btn primary',type:'submit'},'Save server settings');
    const remove=el('button',{class:'btn danger',type:'button',onclick:removeServer},'Remove server');
    add(form,field('Server ID',fields.id),field('Display name',fields.name),field('World directory',fields.worldDir),
      field('systemd unit',fields.unit),field('Service type',fields.systemd),el('p',{class:'sub'},'System services are controlled through non-interactive sudo. The dashboard account needs a narrowly scoped NOPASSWD rule for this exact systemd unit.'),field('Server mods directory',fields.modsDir),field('Configuration file',fields.configFile),
      field('Log file',fields.logFile),save,note);
    add(root,el('h2',{},'Server settings'),el('p',{class:'sub'},'These settings are stored in the dashboard database. Removing a server only removes it from this dashboard; it does not delete its world or stop the service.'),form,remove);
    form.addEventListener('submit',async e=>{
      e.preventDefault();save.disabled=true;note.textContent='Saving…';
      try{
        await api('/servers',{method:'POST',body:{
          id:fields.id.value,name:fields.name.value.trim(),worldDir:fields.worldDir.value.trim(),
          unit:fields.unit.value.trim()||null,systemd:fields.systemd.value,
          modsDir:fields.modsDir.value.trim()||null,configFile:fields.configFile.value.trim()||null,logFile:fields.logFile.value.trim()||null
        }});
        toast('Server settings saved');note.textContent='Saved. Reloading server details…';
        await ctx.refreshServers();await ctx.refresh();location.hash='#/'+ctx.server.id+'/manage';
      }catch(error){note.textContent=error.message;}
      finally{save.disabled=false;}
    });
    async function removeServer(){
      const ok=await confirmDialog({title:'Remove this server from the dashboard?',body:'This does not delete any world files or stop the Luanti service.',confirmLabel:'Remove server',danger:true});
      if(ok===null)return;
      try{await api('/servers/'+encodeURIComponent(ctx.server.id),{method:'DELETE'});await ctx.refreshServers();toast('Server removed');location.hash='#/setup';}
      catch(error){toast(error.message,'bad');}
    }
    api('/servers/'+encodeURIComponent(ctx.server.id)+'/settings').then(({server})=>{
      for(const key of Object.keys(fields))if(key!=='id'){if(fields[key].type==='checkbox')fields[key].checked=Boolean(server[key]);else fields[key].value=server[key]??'';}
    }).catch(error=>{note.textContent=error.message;});
    return { destroy(){} };
  },
};
