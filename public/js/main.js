import { el, clear, toast, confirmDialog } from './dom.js';
import { api, setUnauthorizedHandler } from './api.js';
import overview, { stateText } from './overview.js';
import logs from './logs.js';
import players from './players.js';
import config from './config.js';

const TABS = [overview, players, logs, config];
const app = document.getElementById('app');

const S = { servers: [], serverId: null, tabId: 'overview', status: null, view: null, ui: null, timer: null, fast: 0, pending: false };

setUnauthorizedHandler(() => showLogin());

/* ---------------- login ---------------- */
function showLogin(message) {
  stopPolling();
  window.removeEventListener('hashchange', route);
  clear(app);
  const err = el('p', { class: 'error', role: 'alert' }, message || '');
  const user = el('input', { class: 'field', id: 'u', name: 'username', autocomplete: 'username', required: true });
  const pass = el('input', { class: 'field', id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const form = el(
    'form',
    {
      class: 'login-card',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        try {
          await api('/login', { method: 'POST', body: { username: user.value, password: pass.value } });
          await showApp();
        } catch (ex) {
          err.textContent = ex.message;
        }
      },
    },
    el('div', { class: 'brand' }, el('span', { class: 'brand-mark' }), 'Luanti dashboard'),
    el('div', {}, el('label', { class: 'lbl', for: 'u' }, 'Username'), user),
    el('div', {}, el('label', { class: 'lbl', for: 'p' }, 'Password'), pass),
    err,
    el('button', { class: 'btn primary', type: 'submit' }, 'Sign in'),
  );
  app.append(el('main', { class: 'login' }, form));
  user.focus();
}

/* ---------------- shell ---------------- */
async function showApp() {
  const { user } = await api('/session');
  if (!user) return showLogin();
  clear(app);

  const railList = el('ul', { class: 'rail-list' });
  const rail = el(
    'aside',
    { class: 'rail' },
    el('div', { class: 'brand' }, el('span', { class: 'brand-mark' }), 'Luanti dashboard'),
    el('nav', { 'aria-label': 'Servers' }, railList),
    el(
      'div',
      { class: 'rail-foot' },
      el('span', { class: 'who' }, user),
      el('button', { class: 'linklike', type: 'button', onclick: changePassword }, 'Change password'),
      el('button', { class: 'linklike', type: 'button', onclick: signOut }, 'Sign out'),
    ),
  );
  const main = el('main', { class: 'main' });
  app.append(el('div', { class: 'shell' }, rail, main));
  S.ui = { railList, main };

  await refreshServers();
  window.addEventListener('hashchange', route);
  route();
  startPolling();
}

async function signOut() {
  await api('/logout', { method: 'POST' }).catch(() => {});
  showLogin();
}

async function changePassword() {
  const current = await confirmDialog({ title: 'Change password', confirmLabel: 'Continue', input: { label: 'Current password', placeholder: 'Current password', maxlength: 200 } });
  if (current === null) return;
  const next = await confirmDialog({ title: 'New password', body: 'At least 10 characters.', confirmLabel: 'Change password', input: { label: 'New password', placeholder: 'New password', maxlength: 200 } });
  if (next === null) return;
  try {
    await api('/password', { method: 'POST', body: { current, next } });
    toast('Password changed');
  } catch (e) {
    toast(e.message, 'bad');
  }
}

/* ---------------- routing ---------------- */
function route() {
  const [, id, tab] = location.hash.split('/');
  const target = S.servers.find((s) => s.id === id) || S.servers[0] || null;
  if (!target) {
    S.serverId = null;
    renderEmpty();
    return;
  }
  const tabId = TABS.some((t) => t.id === tab) ? tab : 'overview';
  if (!id || target.id !== id || tab !== tabId) {
    history.replaceState(null, '', `#/${target.id}/${tabId}`);
  }
  if (S.serverId !== target.id) {
    S.serverId = target.id;
    S.status = null;
    S.tabId = null;
    buildServerPage(target);
  }
  if (S.tabId !== tabId) mountTab(tabId);
  renderRail();
  renderTabs();
}

function goto(tabId) {
  location.hash = `#/${S.serverId}/${tabId}`;
}

function renderEmpty() {
  stopView();
  clear(S.ui.main).append(
    el(
      'div',
      { class: 'empty-state' },
      el('h1', {}, 'No servers yet'),
      el('p', {}, 'Add your Luanti servers to the file below, then reload this page. Each entry points at a world folder and, optionally, a systemd unit.'),
      el('p', {}, el('code', {}, 'data/servers.json')),
      el('p', {}, 'The README has an example entry in servers.example.json.'),
    ),
  );
  renderRail();
}

function renderRail() {
  clear(S.ui.railList);
  if (!S.servers.length) {
    S.ui.railList.append(el('li', { class: 'rail-empty' }, 'No servers configured'));
    return;
  }
  for (const s of S.servers) {
    const state = s.id === S.serverId && S.status ? S.status.service.state : s.state;
    S.ui.railList.append(
      el(
        'li',
        {},
        el('a', { class: 'rail-link', href: `#/${s.id}/${S.tabId || 'overview'}`, 'aria-current': s.id === S.serverId ? 'page' : null }, el('span', { class: `dot state-${state}`, title: stateText(state) }), s.name),
      ),
    );
  }
}

/* ---------------- server page ---------------- */
function buildServerPage(server) {
  stopView();
  const title = el('h1', {}, server.name);
  const chip = el('span', { class: 'chip state-unknown' }, 'Checking');
  const btns = {};
  for (const a of ['start', 'restart', 'stop']) {
    btns[a] = el('button', { class: `btn ${a === 'start' ? 'primary' : ''}`, type: 'button', disabled: true, onclick: () => runAction(a) }, a[0].toUpperCase() + a.slice(1));
  }
  const tabs = el('nav', { class: 'tabs', 'aria-label': 'Sections' });
  const panel = el('div', { id: 'panel' });
  clear(S.ui.main).append(
    el('header', { class: 'head' }, el('div', { class: 'head-title' }, title, chip), el('div', { class: 'controls' }, btns.start, btns.restart, btns.stop)),
    tabs,
    panel,
  );
  S.page = { title, chip, btns, tabs, panel };
  refreshStatus();
}

function renderTabs() {
  if (!S.page) return;
  clear(S.page.tabs);
  for (const t of TABS) {
    S.page.tabs.append(el('a', { class: 'tab', href: `#/${S.serverId}/${t.id}`, 'aria-current': t.id === S.tabId ? 'page' : null }, t.label));
  }
}

function stopView() {
  if (S.view && S.view.destroy) S.view.destroy();
  S.view = null;
  S.tabId = null;
}

function mountTab(tabId) {
  if (S.view && S.view.destroy) S.view.destroy();
  clear(S.page.panel);
  S.tabId = tabId;
  const tab = TABS.find((t) => t.id === tabId);
  const server = S.servers.find((s) => s.id === S.serverId);
  S.view = tab.mount(S.page.panel, {
    server,
    getStatus: () => S.status,
    refresh: refreshStatus,
    goto,
    hasTab: (id) => TABS.some((t) => t.id === id),
  });
}

function updateHeader() {
  const st = S.status;
  if (!st || !S.page) return;
  const state = st.service.state;
  S.page.chip.className = `chip state-${state}`;
  S.page.chip.textContent = stateText(state);
  const canControl = st.managed && !S.pending && state !== 'unknown';
  const idle = state === 'inactive' || state === 'failed';
  S.page.btns.start.disabled = !(canControl && idle);
  S.page.btns.restart.disabled = !(canControl && state === 'active');
  S.page.btns.stop.disabled = !(canControl && state === 'active');
}

async function runAction(action) {
  const online = S.status ? S.status.players.length : 0;
  if (action !== 'start' && online > 0) {
    const ok = await confirmDialog({
      title: `${action === 'stop' ? 'Stop' : 'Restart'} the server?`,
      body: `${online} ${online === 1 ? 'player is' : 'players are'} online and will be disconnected.`,
      confirmLabel: action === 'stop' ? 'Stop server' : 'Restart server',
      danger: true,
    });
    if (ok === null) return;
  }
  S.pending = true;
  updateHeader();
  try {
    await api(`/servers/${S.serverId}/action`, { method: 'POST', body: { action } });
    toast(action === 'start' ? 'Starting server' : action === 'stop' ? 'Stopping server' : 'Restarting server');
    S.fast = 12;
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    S.pending = false;
    await refreshStatus();
  }
}

/* ---------------- data ---------------- */
async function refreshServers() {
  try {
    S.servers = (await api('/servers')).servers;
  } catch (e) {
    if (e.status !== 401) toast(e.message, 'bad');
  }
}

async function refreshStatus() {
  const id = S.serverId;
  if (!id) return;
  try {
    const st = await api(`/servers/${id}/status`);
    if (id !== S.serverId) return;
    S.status = st;
    updateHeader();
    renderRail();
    if (S.view && S.view.update) S.view.update(st);
  } catch (e) {
    if (e.status !== 401 && id === S.serverId) toast(e.message, 'bad');
  }
}

function startPolling() {
  stopPolling();
  let n = 0;
  S.timer = setInterval(async () => {
    n++;
    if (document.hidden) return;
    if (S.fast > 0) S.fast--;
    else if (n % 3 !== 0) return; // every ~5s normally, every ~1.7s right after an action
    await refreshStatus();
    if (n % 6 === 0) {
      await refreshServers();
      renderRail();
    }
  }, 1700);
}

function stopPolling() {
  if (S.timer) clearInterval(S.timer);
  S.timer = null;
}

api('/session')
  .then(({ user }) => (user ? showApp() : showLogin()))
  .catch((e) => showLogin(e.message));
