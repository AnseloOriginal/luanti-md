import { el, add, clear, toast, confirmDialog } from './dom.js';
import { api } from './api.js';

const field = (label, input) => el('label', { class: 'setup-field' }, el('span', {}, label), input);
function scopeControls(servers, selected = ['*'], disabled = false) {
  const all = el('input', { type: 'checkbox', checked: selected.includes('*'), disabled });
  const items = servers.map(server => {
    const input = el('input', { type: 'checkbox', checked: selected.includes('*') || selected.includes(server.id), disabled });
    return { id: server.id, input, label: el('label', { class: 'check' }, input, server.name) };
  });
  all.addEventListener('change', () => items.forEach(item => { item.input.disabled = disabled || all.checked; item.input.checked = all.checked; }));
  const wrap = el('div', { class: 'scope-picker' },
    el('label', { class: 'check' }, all, 'All servers'),
    ...items.map(item => item.label));
  if (selected.includes('*')) items.forEach(item => { item.input.disabled = true; });
  return {
    node: wrap,
    value: () => all.checked ? ['*'] : items.filter(item => item.input.checked).map(item => item.id),
    setRole: role => { const owner = role === 'owner'; all.checked = owner; all.disabled = disabled || owner; items.forEach(item => { item.input.disabled = disabled || owner || all.checked; if (owner) item.input.checked = true; }); },
  };
}
function permissionControls(permissionMap, selected = null, role = null) {
  const defaults = el('input', { type: 'checkbox', checked: selected === null });
  const items = Object.entries(permissionMap).map(([id, label]) => {
    const input = el('input', { type: 'checkbox', checked: Array.isArray(selected) && selected.includes(id) });
    return { id, input, label: el('label', { class: 'check' }, input, label) };
  });
  const options = el('div', { class: 'scope-picker' }, ...items.map(item => item.label));
  const update = () => { options.hidden = defaults.checked || role === 'owner'; };
  defaults.addEventListener('change', update);
  const node = el('div', { class: 'permission-picker' },
    el('label', { class: 'check' }, defaults, 'Use role defaults'),
    options);
  return {
    node,
    value: () => defaults.checked || role === 'owner' ? null : items.filter(item => item.input.checked).map(item => item.id),
    setRole: nextRole => { role = nextRole; if (role === 'owner') defaults.checked = true; defaults.disabled = role === 'owner'; update(); },
  };
}
function roleSelect(roles, selected) {
  return el('select', { class: 'field' }, ...Object.entries(roles).map(([id, label]) => el('option', { value: id, selected: id === selected }, label)));
}
function sectionTitle(title, description) {
  return el('section', { class: 'section' }, el('h2', {}, title), el('p', { class: 'sub' }, description));
}

export default {
  async mount(root) {
    clear(root);
    const data = await api('/users');
    const { users, roles, servers, permissions } = data;
    add(root, el('h1', {}, 'Dashboard users'),
      el('p', { class: 'sub' }, 'Create individual logins, assign a role, and restrict each account to selected Luanti servers. Permissions are enforced by the server API, not just hidden in the interface.'));

    const createNote = el('p', { class: 'sub' });
    const username = el('input', { class: 'field', required: true, minlength: 2, maxlength: 32, autocomplete: 'off' });
    const password = el('input', { class: 'field', type: 'password', required: true, minlength: 10, autocomplete: 'new-password' });
    const role = roleSelect(roles, 'viewer');
    const scope = scopeControls(servers, []);
    const permissionSet = permissionControls(permissions, null, role.value);
    role.addEventListener('change', () => { scope.setRole(role.value); permissionSet.setRole(role.value); });
    const createForm = el('form', { class: 'setup-card user-create' },
      field('Username', username), field('Initial password (10 characters minimum)', password),
      field('Role', role), field('Server access', scope.node), field('Permissions', permissionSet.node),
      el('button', { class: 'btn primary', type: 'submit' }, 'Create account'), createNote);
    createForm.addEventListener('submit', async event => {
      event.preventDefault();
      const button = createForm.querySelector('button[type="submit"]');
      button.disabled = true; createNote.textContent = 'Creating account…';
      try {
        await api('/users', { method: 'POST', body: { username: username.value.trim(), password: password.value, role: role.value, serverIds: role.value === 'owner' ? ['*'] : scope.value(), permissions: permissionSet.value() } });
        toast('Dashboard account created'); username.value = ''; password.value = ''; await render();
      } catch (error) { createNote.textContent = error.message; }
      finally { button.disabled = false; }
    });
    add(root, sectionTitle('Create account', 'Each person should have their own login. Do not share the owner account.'), createForm);

    const list = el('div', { class: 'user-list' });
    add(root, sectionTitle('Existing accounts', 'Changes to role, status, or server scope invalidate that account’s existing sessions.'), list);

    async function render() {
      const latest = await api('/users');
      clear(list);
      for (const account of latest.users) {
        const roleInput = roleSelect(latest.roles, account.role);
        const active = el('input', { type: 'checkbox', checked: account.active });
        const scopes = scopeControls(latest.servers, account.serverIds, false);
        const permissionSet = permissionControls(latest.permissions, account.permissions, account.role);
        permissionSet.setRole(account.role);
        roleInput.addEventListener('change', () => { scopes.setRole(roleInput.value); permissionSet.setRole(roleInput.value); });
        const save = el('button', { class: 'btn primary small', type: 'button' }, 'Save access');
        const reset = el('button', { class: 'btn small', type: 'button' }, 'Reset password');
        const remove = el('button', { class: 'btn danger small', type: 'button' }, 'Delete');
        save.addEventListener('click', async () => {
          save.disabled = true;
          try {
            await api('/users/' + encodeURIComponent(account.username), { method: 'PUT', body: { role: roleInput.value, active: active.checked, serverIds: roleInput.value === 'owner' ? ['*'] : scopes.value(), permissions: permissionSet.value() } });
            toast('Access updated'); await render();
          } catch (error) { toast(error.message, 'bad'); save.disabled = false; }
        });
        reset.addEventListener('click', async () => {
          const next = await confirmDialog({ title: 'Reset password for ' + account.username, body: 'The account will be signed out everywhere. Use at least 10 characters.', confirmLabel: 'Reset password', input: { label: 'New password', type: 'password', placeholder: 'New password', maxlength: 200, autocomplete: 'new-password' } });
          if (next === null) return;
          try { await api('/users/' + encodeURIComponent(account.username) + '/password', { method: 'POST', body: { password: next } }); toast('Password reset'); }
          catch (error) { toast(error.message, 'bad'); }
        });
        remove.addEventListener('click', async () => {
          const ok = await confirmDialog({ title: 'Delete ' + account.username + '?', body: 'This permanently removes the dashboard login and its authenticator configuration. It does not affect Luanti worlds or players.', confirmLabel: 'Delete account', danger: true });
          if (ok === null) return;
          try { await api('/users/' + encodeURIComponent(account.username), { method: 'DELETE' }); toast('Account deleted'); await render(); }
          catch (error) { toast(error.message, 'bad'); }
        });
        add(list, el('article', { class: 'user-card' },
          el('header', { class: 'user-card-head' }, el('strong', {}, account.username), el('span', { class: 'sub' }, account.active ? 'Active' : 'Disabled')),
          field('Role', roleInput), field('Account enabled', active),
          field('Server scope', scopes.node), field('Permissions', permissionSet.node),
          el('div', { class: 'user-actions' }, save, reset, remove)));
      }
    }
    await render();
    return { destroy() {} };
  },
};
