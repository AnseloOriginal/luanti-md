import { el, clear, toast, confirmDialog, totpSetupDialog } from './dom.js';
import { api, setUnauthorizedHandler } from './api.js';
import overview, { stateText } from './overview.js';
import logs from './logs.js';
import players from './players.js';
import config from './config.js';
import files from './files.js';
import manage from './manage.js';
import tunnel from './tunnel.js';
import backups from './backups.js';
import contentdb from './contentdb.js';
import users from './users.js';
import playit from './playit.js';
import networking from './networking.js';
import updater from './updater.js';
import games from './games.js';

const TABS = [overview, players, logs, config, files, contentdb, backups, manage, tunnel];
const TAB_PERMISSION = {
  overview: 'servers.read', players: 'players.read', logs: 'logs.read',
  config: 'config.read', files: 'files.read', contentdb: 'mods.read',
  backups: 'backups.read', manage: 'servers.manage', tunnel: 'tunnel.manage',
};
const can = permission => S.permissions.includes('*') || S.permissions.includes(permission);
const visibleTabs = () => TABS.filter(tab => can(TAB_PERMISSION[tab.id]));
const app = document.getElementById('app');
const S = { role: null, permissions: [], servers: [], serverId: null, tabId: 'overview', status: null, view: null, ui: null, timer: null, fast: 0, pending: false };
setUnauthorizedHandler(() => showLogin());

function showLogin(message) {
  stopPolling(); window.removeEventListener('hashchange', route); clear(app);
  const err = el('p', { class: 'error', role: 'alert' }, message || '');
  const user = el('input', { class: 'field', id: 'u', name: 'username', autocomplete: 'username', required: true });
  const pass = el('input', { class: 'field', id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const form = el('form', { class: 'login-card', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    try { const result = await api('/login', { method:'POST', body:{ username:user.value, password:pass.value } }); if(result.needCode){const code=await confirmDialog({title:'Authenticator code',body:result.error||'Enter the current six-digit code from your authenticator app.',confirmLabel:'Verify',input:{label:'6-digit code',placeholder:'000000',maxlength:6,inputmode:'numeric',autocomplete:'one-time-code'}});if(code===null)return;const verified=await api('/login',{method:'POST',body:{username:user.value,password:pass.value,code}});if(verified.needCode)throw new Error(verified.error||'Authenticator code required');} await showApp(); }
    catch (ex) { err.textContent = ex.message; }
  }}, el('div',{class:'brand'},el('span',{class:'brand-mark'}),'Luanti dashboard'),
  el('div',{},el('label',{class:'lbl',for:'u'},'Username'),user),
  el('div',{},el('label',{class:'lbl',for:'p'},'Password'),pass),err,
  el('button',{class:'btn primary',type:'submit'},'Sign in'));
  app.append(el('main',{class:'login'},form)); user.focus();
}

async function showApp() {
  const { user, role, permissions } = await api('/session'); if (!user) return showLogin(); S.role = role; S.permissions = permissions || []; clear(app);
  const railList = el('ul',{class:'rail-list'});
  const rail = el('aside',{class:'rail'},el('div',{class:'brand'},el('span',{class:'brand-mark'}),'Luanti dashboard'),
    el('nav',{'aria-label':'Servers'},railList),
    el('div',{class:'rail-foot'},el('span',{class:'who'},user),
      can('servers.manage') ? el('button',{class:'linklike',type:'button',onclick:()=>{location.hash='#/setup';}},'Add server') : null,
      S.role === 'owner' ? el('button',{class:'linklike',type:'button',onclick:()=>{location.hash='#/users';}},'User management') : null,
      el('button',{class:'linklike',type:'button',onclick:changePassword},'Change password'),
      el('button',{class:'linklike',type:'button',onclick:toggleTwoFactor},'Two-factor authentication'),
      el('button',{class:'linklike',type:'button',onclick:signOut},'Sign out')));
  const main = el('main',{class:'main'}); app.append(el('div',{class:'shell'},rail,main)); S.ui={railList,main};
  await refreshServers(); window.addEventListener('hashchange',route); route(); startPolling();
}
async function signOut(){await api('/logout',{method:'POST'}).catch(()=>{});showLogin();}
async function toggleTwoFactor(){
  const session = await api('/session');
  if (session.totp) {
    const password = await confirmDialog({ title:'Confirm your password', body:'Required to disable two-factor authentication.', confirmLabel:'Continue', input:{ label:'Current password', placeholder:'Current password', maxlength:200, type:'password', autocomplete:'current-password' } });
    if (password === null) return;
    const code = await confirmDialog({ title:'Disable two-factor authentication?', body:'Enter a current authenticator code to confirm.', confirmLabel:'Disable 2FA', danger:true, input:{ label:'6-digit code', placeholder:'000000', maxlength:6, inputmode:'numeric', autocomplete:'one-time-code' } });
    if (code === null) return;
    try { await api('/2fa/disable', { method:'POST', body:{ currentPassword:password, code } }); toast('Two-factor authentication disabled'); }
    catch (error) { toast(error.message, 'bad'); }
    return;
  }
  try {
    const password = await confirmDialog({ title:'Confirm your password', body:'Required to enable two-factor authentication.', confirmLabel:'Continue', input:{ label:'Current password', placeholder:'Current password', maxlength:200, type:'password', autocomplete:'current-password' } });
    if (password === null) return;
    const setup = await api('/2fa/setup', { method:'POST', body:{ currentPassword:password } });
    const code = await totpSetupDialog(setup);
    if (code === null) return;
    await api('/2fa/enable', { method:'POST', body:{ code } });
    toast('Two-factor authentication enabled');
  } catch (error) { toast(error.message, 'bad'); }
}
async function changePassword(){
  const current=await confirmDialog({title:'Change password',confirmLabel:'Continue',input:{label:'Current password',placeholder:'Current password',maxlength:200,type:'password',autocomplete:'current-password'}});
  if(current===null)return;
  const next=await confirmDialog({title:'New password',body:'At least 10 characters.',confirmLabel:'Change password',input:{label:'New password',placeholder:'New password',maxlength:200,type:'password',autocomplete:'new-password'}});
  if(next===null)return;
  try{await api('/password',{method:'POST',body:{current,next}});toast('Password changed. Sign in again.');showLogin();}catch(e){toast(e.message,'bad');}
}
function route(){
  const [,id,tab]=location.hash.split('/');
  if (id === 'networking' || id === 'playit') {
    if (!can('tunnel.read')) {
      location.hash = S.servers[0] ? '#/' + S.servers[0].id + '/overview' : '#/setup';
      return;
    }
    stopView(); S.page = null; S.serverId = null; S.tabId = id;
    clear(S.ui.main);
    const title = id === 'networking' ? 'Networking' : 'Playit';
    const header = el('header', { class: 'head' }, el('div', { class: 'head-title' }, el('h1', {}, title)));
    const panel = el('div', { id: 'panel' });
    S.ui.main.append(header, panel);
    const module = id === 'networking' ? networking : playit;
    S.view = module.mount(panel, { role:S.role, permissions:S.permissions, servers:S.servers, refreshServers });
    renderRail();
    return;
  }
  if(id==='games'){
    if(S.role !== 'owner'){location.hash = S.servers[0] ? '#/'+S.servers[0].id+'/overview' : '#/setup';return;}
    stopView();S.serverId=null;S.tabId='games';clear(S.ui.main);
    const header=el('header',{class:'head'},el('div',{class:'head-title'},el('h1',{},'GitHub games')));
    const panel=el('div',{id:'panel'});S.ui.main.append(header,panel);
    S.view=games.mount(panel);renderRail();return;
  }
  if(id==='update'){
    if(S.role !== 'owner'){location.hash = S.servers[0] ? '#/'+S.servers[0].id+'/overview' : '#/setup';return;}
    stopView();S.serverId=null;S.tabId='update';clear(S.ui.main);
    const header=el('header',{class:'head'},el('div',{class:'head-title'},el('h1',{},'Dashboard updates')));
    const panel=el('div',{id:'panel'});S.ui.main.append(header,panel);
    S.view=updater.mount(panel);renderRail();return;
  }
  if(id==='users'){
    if(S.role !== 'owner'){location.hash = S.servers[0] ? '#/'+S.servers[0].id+'/overview' : '#/setup';return;}
    stopView();S.serverId=null;S.tabId=null;clear(S.ui.main);users.mount(S.ui.main).catch(error=>toast(error.message,'bad'));renderRail();return;
  }
  if(id==='setup'){
    if(!can('servers.manage')){location.hash = S.servers[0] ? '#/'+S.servers[0].id+'/overview' : '#/';return;}
    S.serverId=null;renderEmpty();return;
  }
  const target=S.servers.find(s=>s.id===id)||S.servers[0]||null;
  if(!target){S.serverId=null;renderEmpty();return;}
  const allowedTabs=visibleTabs();
  const tabId=allowedTabs.some(t=>t.id===tab)?tab:'overview';
  if(!id||target.id!==id||tab!==tabId)history.replaceState(null,'',`#/${target.id}/${tabId}`);
  if(S.serverId!==target.id){S.serverId=target.id;S.status=null;S.tabId=null;buildServerPage(target);}
  if(S.tabId!==tabId)mountTab(tabId);renderRail();renderTabs();
}
function goto(tabId){location.hash=`#/${S.serverId}/${tabId}`;}
function renderEmpty(){
  stopView(); clear(S.ui.main);
  const title=el('h1',{},'Add your Luanti server');
  const desc=el('p',{class:'sub'},'The setup wizard can discover worlds, configuration files and systemd services. You can also enter paths manually.');
  const world=el('input',{class:'field',placeholder:'/path/to/world',required:true});
  const id=el('input',{class:'field',placeholder:'my-server',required:true});
  const name=el('input',{class:'field',placeholder:'Server display name'});
  const unit=el('input',{class:'field',placeholder:'luanti.service (optional)'});
  const configPath=el('input',{class:'field',placeholder:'/path/to/luanti.conf (optional)'});
  const log=el('input',{class:'field',placeholder:'/path/to/debug.txt (optional)'});
  const mods=el('input',{class:'field',placeholder:'/path/to/server/mods (optional)'});
  const systemd=el('select',{class:'field'},el('option',{value:'system'},'System service'),el('option',{value:'user'},'User service'));
  const note=el('p',{class:'sub'});
  const discovered=el('div',{class:'file-list'});
  const field=(label,input)=>el('label',{class:'setup-field'},el('span',{},label),input);
  const form=el('form',{class:'setup-card',onsubmit:async e=>{
    e.preventDefault();note.textContent='Saving server…';
    try{await api('/servers',{method:'POST',body:{id:id.value.trim(),name:name.value.trim()||id.value.trim(),worldDir:world.value.trim(),unit:unit.value.trim()||null,systemd:systemd.value,configFile:configPath.value.trim()||null,logFile:log.value.trim()||null,modsDir:mods.value.trim()||null}});
      toast('Server added');await refreshServers();location.hash = '#/' + encodeURIComponent(id.value.trim()) + '/overview';
    }catch(err){note.textContent=err.message;}
  }},field('Server ID',id),field('Display name',name),field('World directory',world),field('systemd unit',unit),field('Service type',systemd),field('Configuration file',configPath),field('Log file',log),field('Server mods directory',mods),el('p',{class:'sub'},'System services use non-interactive sudo. The dashboard account needs a narrowly scoped NOPASSWD rule for this exact systemd unit.'),el('button',{class:'btn primary',type:'submit'},'Add server'),note);
  const discover=el('button',{class:'btn',type:'button',onclick:async()=>{
    note.textContent='Searching common Luanti locations…';
    try{const d=await api('/setup/discover');clear(discovered);
      if(!d.worlds.length)discovered.append(el('p',{class:'sub'},'No worlds found in common locations. Enter the path manually.'));
      for(const w of d.worlds)discovered.append(el('button',{class:'btn small',type:'button',onclick:()=>{
        world.value=w.worldDir;if(!id.value)id.value=w.name.toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-|-$/g,'').slice(0,32);if(!name.value)name.value=w.name;
        unit.value=w.unit||'';configPath.value=w.configFile||'';log.value=w.logFile||'';mods.value=w.modsDir||'';
        note.textContent=[w.unit?`systemd unit ${w.unit}`:'no systemd unit matched this world (enter it if you have one)',w.configFile?'config found':'no config found',w.logFile?'log found':'no debug.txt found',w.modsDir?'mods folder found':'no mods folder found'].join(' · ');
      }},`Use world: ${w.worldDir}`));
      note.textContent=`Found ${d.worlds.length} world(s), ${d.configs.length} config(s), ${d.units.length} service(s), ${d.modDirs.length} mod directory(ies). Select a world below.`;
    }catch(e){note.textContent=e.message;}
  }},'Discover installation');
  if(!can('servers.manage')){
    clear(S.ui.main).append(el('div',{class:'empty-state'},el('h1',{},'No Luanti servers assigned'),el('p',{class:'sub'},'Your dashboard account does not currently have access to any servers. Ask the Owner to assign a server to your account.')));renderRail();return;
  }
  clear(S.ui.main).append(el('div',{class:'empty-state'},title,desc,discover,discovered,form));renderRail();
}
function renderRail(){
  clear(S.ui.railList);
  if(!S.servers.length) S.ui.railList.append(el('li',{class:'rail-empty'},'No servers configured'));
  const selectedServerTab = TABS.some(tab => tab.id === S.tabId) ? S.tabId : 'overview';
  for(const s of S.servers){const state=s.id===S.serverId&&S.status?S.status.service.state:s.state;
    S.ui.railList.append(el('li',{},el('a',{class:'rail-link',href:`#/${s.id}/${selectedServerTab}`,'aria-current':s.id===S.serverId?'page':null},el('span',{class:`dot state-${state}`,title:stateText(state)}),s.name)));
  }
  if (S.role === 'owner') {
    S.ui.railList.append(el('li',{class:'rail-divider'},'Administration'));
    S.ui.railList.append(el('li',{},el('a',{class:'rail-link',href:'#/update','aria-current':S.tabId==='update'?'page':null},el('span',{class:'dot state-unknown'}),'Updates')));
    S.ui.railList.append(el('li',{},el('a',{class:'rail-link',href:'#/games','aria-current':S.tabId==='games'?'page':null},el('span',{class:'dot state-unknown'}),'Games')));
  }
  if (can('tunnel.read')) {
    S.ui.railList.append(el('li', { class:'rail-divider' }, 'Infrastructure'));
    for (const item of [{id:'networking',label:'Networking'},{id:'playit',label:'Playit'}]) {
      S.ui.railList.append(el('li', {}, el('a', { class:'rail-link', href:'#/'+item.id, 'aria-current':S.tabId===item.id?'page':null },
        el('span', { class:'dot state-unknown' }), item.label)));
    }
  }
}
function buildServerPage(server){
  stopView();const title=el('h1',{},server.name);const chip=el('span',{class:'chip state-unknown'},'Checking');const btns={};
  for(const a of ['start','restart','stop'])btns[a]=el('button',{class:`btn ${a==='start'?'primary':''}`,type:'button',disabled:true,hidden:!can('service.control'),onclick:()=>runAction(a)},a[0].toUpperCase()+a.slice(1));
  const tabs=el('nav',{class:'tabs','aria-label':'Sections'});const panel=el('div',{id:'panel'});
  clear(S.ui.main).append(el('header',{class:'head'},el('div',{class:'head-title'},title,chip),el('div',{class:'controls'},btns.start,btns.restart,btns.stop)),tabs,panel);
  S.page={title,chip,btns,tabs,panel};refreshStatus();
}
function renderTabs(){if(!S.page)return;clear(S.page.tabs);for(const t of visibleTabs())S.page.tabs.append(el('a',{class:'tab',href:`#/${S.serverId}/${t.id}`,'aria-current':t.id===S.tabId?'page':null},t.label));}
function stopView(){if(S.view?.destroy)S.view.destroy();S.view=null;S.tabId=null;}
function mountTab(tabId){
  if(S.view?.destroy)S.view.destroy();clear(S.page.panel);S.tabId=tabId;
  const tab=TABS.find(t=>t.id===tabId);const server=S.servers.find(s=>s.id===S.serverId);
  S.view=tab.mount(S.page.panel,{server,role:S.role,permissions:S.permissions,getStatus:()=>S.status,refresh:refreshStatus,refreshServers,goto,hasTab:id=>visibleTabs().some(t=>t.id===id)});
}
function updateHeader(){
  const st=S.status;if(!st||!S.page)return;const state=st.service.state;S.page.chip.className=`chip state-${state}`;S.page.chip.textContent=stateText(state);
  const can=st.managed&&!S.pending&&state!=='unknown';const idle=state==='inactive'||state==='failed';
  S.page.btns.start.disabled=!(can&&idle);S.page.btns.restart.disabled=!(can&&state==='active');S.page.btns.stop.disabled=!(can&&state==='active');
}
async function runAction(action){
  const online=S.status?S.status.players.length:0;
  if(action!=='start'&&online>0){const ok=await confirmDialog({title:`${action==='stop'?'Stop':'Restart'} the server?`,body:`${online} ${online===1?'player is':'players are'} online and will be disconnected.`,confirmLabel:action==='stop'?'Stop server':'Restart server',danger:true});if(ok===null)return;}
  S.pending=true;updateHeader();
  try{await api(`/servers/${S.serverId}/action`,{method:'POST',body:{action}});toast(action==='start'?'Starting server':action==='stop'?'Stopping server':'Restarting server');S.fast=12;}
  catch(e){toast(e.message,'bad');}finally{S.pending=false;await refreshStatus();}
}
async function refreshServers(){try{S.servers=(await api('/servers')).servers;if(S.page&&S.serverId){const current=S.servers.find(s=>s.id===S.serverId);if(current)S.page.title.textContent=current.name;renderRail();}return S.servers;}catch(e){if(e.status!==401)toast(e.message,'bad');return [];}}
async function refreshStatus(){
  const id=S.serverId;if(!id)return;
  try{const st=await api(`/servers/${id}/status`);if(id!==S.serverId)return;S.status=st;updateHeader();renderRail();if(S.view?.update)S.view.update(st);}
  catch(e){if(e.status!==401&&id===S.serverId)toast(e.message,'bad');}
}
function startPolling(){stopPolling();let n=0;S.timer=setInterval(async()=>{n++;if(document.hidden)return;if(S.fast>0)S.fast--;else if(n%3!==0)return;await refreshStatus();if(n%6===0){await refreshServers();renderRail();}},1700);}
function stopPolling(){if(S.timer)clearInterval(S.timer);S.timer=null;}
api('/session').then(({user})=>user?showApp():showLogin()).catch(e=>showLogin(e.message));
