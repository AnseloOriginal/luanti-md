import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  mount(root, ctx) {
    const owner = ctx.role === 'owner';
    const status = el('p', { class:'sub' }, 'Loading the four shared tunnel slots…');
    const list = el('div', { class:'tunnel-pool' });
    const save = el('button', { class:'btn primary', type:'button', disabled:!owner, onclick:savePool }, 'Save tunnel pool');
    const reload = el('button', { class:'btn', type:'button', onclick:load }, 'Reload');
    add(root,
      el('p', { class:'sub' }, 'Manage the four UDP tunnel slots available on the Playit Free plan. Create or edit tunnels in Playit, then record each tunnel’s public endpoint and Local Port here before assigning it to a world.'),
      el('p', { class:'notice' }, 'The dashboard does not create tunnels or verify individual tunnel connectivity. It records your Playit configuration and checks the shared local agent separately.'),
      status, list, el('div', { class:'actions' }, save, reload),
      !owner ? el('p', { class:'sub' }, 'Only the Owner can edit tunnel details or assign worlds.') : null,
      el('p', { class:'sub' }, 'Create Custom UDP tunnels in ', el('a', { href:'https://playit.gg/account/tunnels', target:'_blank', rel:'noopener noreferrer' }, 'Playit tunnel settings'), '. Use 127.0.0.1 as the origin host. Enter the tunnel’s Local Port in its slot above; assigning it makes that world listen on the same local port.'),
    );

    let slots = [];
    let servers = [];
    function field(label, input, help) {
      return el('label', { class:'field-wrap' }, el('span', { class:'lbl' }, label), input, help ? el('small', { class:'sub' }, help) : null);
    }
    function buildSlot(slot) {
      const name = el('input', { class:'field', maxlength:100, value:slot.name || '', placeholder:'e.g. Skyblock tunnel', disabled:!owner });
      const host = el('input', { class:'field', value:slot.publicHostname || '', placeholder:'example.ply.gg', disabled:!owner });
      const ip = el('input', { class:'field', value:slot.publicIp || '', placeholder:'Optional public IP', disabled:!owner });
      const port = el('input', { class:'field', type:'number', min:1, max:65535, value:slot.publicPort || '', placeholder:'Public UDP port', disabled:!owner });
      const localPort = el('input', { class:'field', type:'number', min:1, max:65535, value:slot.localPort || '', placeholder:'Local/origin UDP port', disabled:!owner });
      const configured = el('input', { type:'checkbox', checked:Boolean(slot.configured), disabled:!owner });
      const assigned = el('select', { class:'field', disabled:!owner });
      assigned.append(el('option', { value:'' }, 'Unassigned'));
      for (const server of servers) assigned.append(el('option', { value:server.id }, server.name + ' · local ' + server.localPort));
      assigned.value = slot.serverId || '';
      return {
        slot:slot.slot, name, host, ip, port, localPort, configured, assigned,
        card:el('section', { class:'section tunnel-slot' },
          el('div', { class:'tunnel-slot-head' }, el('h2', {}, 'Tunnel ' + slot.slot), el('span', { class:'chip ' + ('state-unknown') }, slot.configured ? 'Configured' : 'Empty')),
          field('Tunnel name',name),
          field('Public hostname',host,'Hostname only; do not include a protocol or port.'),
          field('Public IP',ip),
          field('Public UDP port',port,'The address and port players connect to. This does not need to match the local/origin port.'),
          field('Local/origin UDP port',localPort,'Copy the Local Port from this tunnel in Playit. When assigned, the dashboard writes this port into the world’s Luanti configuration.'),
          el('label', { class:'check-row' }, configured, el('span', {}, 'Tunnel exists in my Playit account')),
          field('Assigned world',assigned,'A world can use only one tunnel, and a tunnel can belong to only one world.'),
        ),
      };
    }
    async function load() {
      save.disabled = true;
      try {
        const data = await api('/networking');
        servers = data.servers || [];
        slots = (data.tunnels || []).map(buildSlot);
        clear(list);
        for (const slot of slots) list.append(slot.card);
        status.textContent = 'Four tunnel slots · ' + slots.filter(slot=>slot.configured).length + ' configured · ' + slots.filter(slot=>slot.assigned.value).length + ' assigned';
        save.disabled = !owner;
      } catch (error) {
        status.textContent = error.message;
        save.disabled = true;
      }
    }
    async function savePool() {
      save.disabled = true;
      try {
        const changingWorlds = slots.filter(slot => {
          if (!slot.assigned.value) return false;
          const server = servers.find(item => item.id === slot.assigned.value);
          return !server || Number(server.localPort) !== Number(slot.localPort.value);
        }).map(slot => servers.find(item => item.id === slot.assigned.value)?.name || slot.assigned.value);
        if (changingWorlds.length) {
          const accepted = await confirmDialog({
            title:'Apply Playit origin ports?',
            body:'The dashboard will change the Luanti listening port for: ' + changingWorlds.join(', ') +
              '. Any running world that changes port will restart and disconnect its players. Stopped worlds will use the new port next time they start.',
            confirmLabel:'Apply and restart if needed',
            danger:true,
          });
          if (accepted === null) return;
        }
        const tunnels = slots.map(slot => ({
          slot:slot.slot, name:slot.name.value, publicHostname:slot.host.value,
          publicIp:slot.ip.value, publicPort:slot.port.value || null, localPort:slot.localPort.value || null,
          configured:slot.configured.checked, serverId:slot.assigned.value || null,
        }));
        const result = await api('/networking', { method:'PUT', body:{ tunnels } });
        const restarted = (result.restartedWorlds || []).map(world => world.name + ' (' + world.localPort + ')');
        const stopped = (result.pendingRestarts || []).map(world => world.name + ' (will use ' + world.localPort + ' on next start)');
        const details = [...restarted, ...stopped];
        toast('Tunnel pool saved' + (details.length ? ' · ' + details.join(', ') : ''));
        slots = result.tunnels.map(buildSlot);
        await load();
      } catch (error) { toast(error.message, 'bad'); }
      finally { save.disabled = !owner; }
    }
    load();
    return { destroy() {} };
  },
};
