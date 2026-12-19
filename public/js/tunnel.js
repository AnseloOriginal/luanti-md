import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

export default {
  id: 'tunnel',
  label: 'Remote access',
  mount(root) {
    const note = el('p', { class: 'sub' });
    const status = el('div', { class: 'notice' }, 'Checking tunnel status…');
    const token = el('input', { class: 'field', type: 'password', autocomplete: 'off', placeholder: 'Cloudflare API token' });
    const account = el('input', { class: 'field', placeholder: 'Cloudflare account ID' });
    const zone = el('input', { class: 'field', placeholder: 'Cloudflare zone ID' });
    const accountPick = el('select', { class: 'field', onchange: selectAccount }, el('option', { value: '' }, 'Choose detected account'));
    const zonePick = el('select', { class: 'field', onchange: () => { zone.value = zonePick.value; } }, el('option', { value: '' }, 'Choose detected zone'));
    const hostname = el('input', { class: 'field', placeholder: 'dashboard.example.com' });
    const name = el('input', { class: 'field', value: 'luanti-dashboard', maxlength: 64 });
    const discover = el('button', { class: 'btn', type: 'button', onclick: discoverAccount }, 'Find my Cloudflare accounts and zones');
    const install = el('button', { class: 'btn', type: 'button', onclick: installBinary }, 'Install / update cloudflared');
    const setup = el('button', { class: 'btn primary', type: 'button', onclick: setupTunnel }, 'Create tunnel and DNS route');
    const remove = el('button', { class: 'btn danger', type: 'button', onclick: removeTunnel, hidden: true }, 'Remove tunnel');
    const field = (label, input) => el('label', { class: 'setup-field' }, el('span', {}, label), input);
    let detectedZones = [];

    add(root,
      el('h2', {}, 'Cloudflare Tunnel'),
      el('p', { class: 'sub' }, 'Expose this dashboard through your own Cloudflare hostname. The connector runs locally as the dashboard service user; no inbound port needs to be opened.'),
      status,
      el('div', { class: 'setup-card' },
        field('Cloudflare API token', token),
        discover,
        field('Detected account', accountPick),
        field('Account ID (or enter manually)', account),
        field('Detected zone', zonePick),
        field('Zone ID (or enter manually)', zone),
        field('Dashboard hostname', hostname),
        field('Tunnel name', name),
        note,
        install,
        setup),
      remove,
      el('p', { class: 'sub' }, 'Create a Cloudflare API token with Account → Cloudflare Tunnel → Write (or Cloudflare One Connectors → Write), Account → Account Settings → Read, Zone → Zone → Read, and Zone → DNS → Edit. Your token is encrypted before it is stored and is never shown again. Two-factor authentication must be enabled first.'));

    async function askCode(title) {
      return confirmDialog({ title, body:'Enter a fresh six-digit authenticator code to confirm this action.', confirmLabel:'Continue', input:{ label:'6-digit code', placeholder:'000000', maxlength:6 } });
    }
    function selectAccount() {
      account.value = accountPick.value;
      clear(zonePick);
      zonePick.append(el('option', { value:'' }, 'Choose detected zone'));
      for (const item of detectedZones.filter(item => item.accountId === accountPick.value)) {
        zonePick.append(el('option', { value:item.id }, item.name));
      }
      if (zonePick.options.length === 2) zonePick.selectedIndex = 1;
      zone.value = zonePick.value;
    }
    async function discoverAccount() {
      discover.disabled = true;
      note.textContent = 'Checking Cloudflare account and zone access…';
      try {
        const code = await askCode('Confirm Cloudflare discovery');
        if (code === null) return;
        const result = await api('/tunnel/discover', { method:'POST', body:{ apiToken:token.value, code } });
        clear(accountPick);
        accountPick.append(el('option', { value:'' }, 'Choose detected account'));
        for (const item of result.accounts) accountPick.append(el('option', { value:item.id }, item.name));
        detectedZones = result.zones;
        if (!result.accounts.length) throw new Error('No Cloudflare accounts were returned for this token.');
        if (result.accounts.length === 1) { accountPick.selectedIndex = 1; selectAccount(); }
        note.textContent = `Found ${result.accounts.length} account(s) and ${result.zones.length} zone(s). Choose the account and zone, or enter their IDs manually.`;
      } catch (error) { note.textContent = error.message; }
      finally { discover.disabled = false; }
    }
    async function refresh() {
      try {
        const data = await api('/tunnel/status');
        if (!data.configured) {
          status.textContent = data.installed ? 'cloudflared is installed. No tunnel is configured yet.' : 'No tunnel configured. Install cloudflared, then create a tunnel.';
          remove.hidden = true;
          setup.disabled = false;
        } else {
          status.textContent = `${data.hostname} · Cloudflare: ${data.status} · Connector: ${data.running ? 'running' : 'stopped'} · ${data.connections} connection(s)`;
          remove.hidden = false;
          hostname.value = data.hostname;
          name.value = data.name || name.value;
          setup.disabled = true;
        }
      } catch (error) { status.textContent = error.message; }
    }
    async function installBinary() {
      install.disabled = true; note.textContent = 'Downloading and verifying the latest official cloudflared release…';
      try {
        const code = await askCode('Confirm cloudflared installation');
        if (code === null) return;
        const result = await api('/tunnel/install', { method:'POST', body:{ code } });
        note.textContent = `Installed cloudflared ${result.version}. Connector ${result.running ? 'started' : 'will start after tunnel setup'}.`;
        toast('cloudflared installed');
        await refresh();
      } catch (error) { note.textContent = error.message; }
      finally { install.disabled = false; }
    }
    async function setupTunnel() {
      setup.disabled = true; note.textContent = 'Creating tunnel, configuring its route and adding DNS…';
      try {
        const code = await askCode('Confirm tunnel creation');
        if (code === null) return;
        const result = await api('/tunnel/setup', { method:'POST', body:{
          code, apiToken:token.value, accountId:account.value.trim(), zoneId:zone.value.trim(),
          hostname:hostname.value.trim(), name:name.value.trim()
        } });
        token.value = '';
        note.textContent = result.message;
        toast('Cloudflare tunnel configured');
        await refresh();
      } catch (error) { note.textContent = error.message; await refresh(); }
      finally { setup.disabled = false; }
    }
    async function removeTunnel() {
      const ok = await confirmDialog({ title:'Remove Cloudflare Tunnel?', body:'This removes the tunnel and its DNS record from Cloudflare. It does not delete your Luanti server or playit configuration.', confirmLabel:'Remove tunnel', danger:true });
      if (ok === null) return;
      try {
        const code = await askCode('Confirm tunnel removal');
        if (code === null) return;
        await api('/tunnel', { method:'DELETE', body:{ code } });
        toast('Tunnel removed'); await refresh();
      } catch (error) { toast(error.message, 'bad'); }
    }
    refresh();
    return { destroy() {} };
  },
};
