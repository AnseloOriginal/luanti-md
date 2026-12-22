import { getServers, getUserRecord, getUserRecords, updateUserRecord, deleteUserRecord, getTotpRecord } from '../config.js';
import { setPassword, invalidateUserSessions } from '../auth.js';
import { ROLES, PERMISSION_LABELS } from '../permissions.js';
import { audit } from '../audit.js';

const USER_RE = /^[A-Za-z0-9_.-]{2,32}$/;
const validRoles = new Set(Object.keys(ROLES));
const validPermissions = new Set(Object.keys(PERMISSION_LABELS));
const publicUser = user => ({
  username: user.username, role: user.role, active: user.active,
  serverIds: user.serverIds, permissions: user.permissions, totp: Boolean(getTotpRecord(user.username)?.enabled), updatedAt: user.updatedAt,
});

function validateScope(serverIds) {
  if (!Array.isArray(serverIds) || serverIds.length > 100) throw new Error('Choose one or more server scopes.');
  if (serverIds.includes('*')) {
    if (serverIds.length !== 1) throw new Error('All-server access cannot be combined with individual servers.');
    return ['*'];
  }
  const known = new Set(getServers().map(server => server.id));
  if (serverIds.some(id => typeof id !== 'string' || !known.has(id))) throw new Error('One or more selected servers no longer exist.');
  return [...new Set(serverIds)];
}
function validatePermissions(permissions) {
  if (permissions === null) return null;
  if (!Array.isArray(permissions) || permissions.length > validPermissions.size || permissions.some(permission => !validPermissions.has(permission))) {
    throw new Error('Choose only supported permissions. User management and tunnel administration remain Owner-only.');
  }
  return [...new Set(permissions)];
}
function ownerCount() {
  return getUserRecords().filter(user => user.role === 'owner' && user.active).length;
}

export default async function userRoutes(app) {
  app.get('/api/users', async () => ({
    users: getUserRecords().map(publicUser),
    roles: ROLES,
    servers: getServers().map(({ id, name }) => ({ id, name })),
    permissions: PERMISSION_LABELS,
  }));

  app.post('/api/users', async (req, reply) => {
    const { username, password, role, serverIds, permissions } = req.body || {};
    if (!USER_RE.test(String(username || ''))) return reply.code(400).send({ error: 'Username must be 2-32 characters: letters, digits, . _ -' });
    if (getUserRecord(username)) return reply.code(409).send({ error: 'That username already exists.' });
    if (!validRoles.has(role)) return reply.code(400).send({ error: 'Choose a valid role.' });
    try {
      const scope = role === 'owner' ? ['*'] : validateScope(serverIds);
      const customPermissions = role === 'owner' || permissions === undefined ? null : validatePermissions(permissions);
      setPassword(username, String(password || ''));
      updateUserRecord(username, { role, active: true, serverIds: scope, permissions: customPermissions });
      audit(req.user, '-', 'created dashboard account ' + username + ' (' + role + ')');
      return { ok: true, user: publicUser(getUserRecord(username)) };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.put('/api/users/:username', async (req, reply) => {
    const username = req.params.username;
    const current = getUserRecord(username);
    if (!current) return reply.code(404).send({ error: 'Dashboard account not found.' });
    const { role, active, serverIds, permissions } = req.body || {};
    if (role !== undefined && !validRoles.has(role)) return reply.code(400).send({ error: 'Choose a valid role.' });
    const nextRole = role ?? current.role;
    const nextActive = active === undefined ? current.active : Boolean(active);
    if (current.role === 'owner' && (nextRole !== 'owner' || !nextActive) && ownerCount() <= 1) {
      return reply.code(409).send({ error: 'The last active owner cannot be demoted or disabled.' });
    }
    if (username === req.user && (nextRole !== 'owner' || !nextActive)) {
      return reply.code(409).send({ error: 'You cannot demote or disable your own owner account.' });
    }
    try {
      const scope = nextRole === 'owner' ? ['*'] : (serverIds === undefined ? current.serverIds : validateScope(serverIds));
      const customPermissions = nextRole === 'owner' ? null : (permissions === undefined ? current.permissions : validatePermissions(permissions));
      const updated = updateUserRecord(username, { role: nextRole, active: nextActive, serverIds: scope, permissions: customPermissions });
      if (!nextActive || nextRole !== current.role || JSON.stringify(scope) !== JSON.stringify(current.serverIds) || JSON.stringify(customPermissions) !== JSON.stringify(current.permissions)) invalidateUserSessions(username);
      audit(req.user, '-', 'updated dashboard account ' + username + ' (' + nextRole + ', ' + (nextActive ? 'active' : 'disabled') + ')');
      return { ok: true, user: publicUser(updated) };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.post('/api/users/:username/password', async (req, reply) => {
    const username = req.params.username;
    if (!getUserRecord(username)) return reply.code(404).send({ error: 'Dashboard account not found.' });
    try {
      setPassword(username, String(req.body?.password || ''));
      invalidateUserSessions(username);
      audit(req.user, '-', 'reset password for dashboard account ' + username);
      return { ok: true };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.delete('/api/users/:username', async (req, reply) => {
    const username = req.params.username;
    const current = getUserRecord(username);
    if (!current) return reply.code(404).send({ error: 'Dashboard account not found.' });
    if (username === req.user) return reply.code(409).send({ error: 'You cannot delete the account you are currently using.' });
    if (current.role === 'owner' && current.active && ownerCount() <= 1) return reply.code(409).send({ error: 'The last active owner cannot be deleted.' });
    deleteUserRecord(username);
    invalidateUserSessions(username);
    audit(req.user, '-', 'deleted dashboard account ' + username);
    return { ok: true };
  });
}
